package main

import (
	"bytes"
	"encoding/json"
	"errors"
	"flag"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"os"
	"path/filepath"
	"runtime"
	"strings"
	"time"
)

type registration struct {
	Device struct {
		ID string `json:"id"`
	} `json:"device"`
	NodeToken string `json:"node_token"`
}

func main() {
	if err := run(os.Args[1:]); err != nil {
		fmt.Fprintln(os.Stderr, err)
		os.Exit(1)
	}
}

func run(args []string) error {
	if len(args) > 0 && args[0] == "serve" {
		return serve(args[1:])
	}
	if len(args) == 0 || args[0] != "pair" {
		return errors.New("用法: sahayi-node pair --server https://sahayi.example.com [--name 设备名]")
	}
	flags := flag.NewFlagSet("pair", flag.ContinueOnError)
	server := flags.String("server", "", "管理服务 HTTPS 地址")
	hostname, _ := os.Hostname()
	name := flags.String("name", hostname, "设备名称")
	if err := flags.Parse(args[1:]); err != nil {
		return err
	}
	origin, err := url.Parse(*server)
	if err != nil || origin.Hostname() == "" || origin.User != nil || origin.RawQuery != "" || origin.Fragment != "" || strings.Trim(origin.Path, "/") != "" {
		return errors.New("请输入管理服务的根地址")
	}
	host := origin.Hostname()
	loopback := host == "localhost" || host == "127.0.0.1" || host == "::1"
	if origin.Scheme != "https" && !(origin.Scheme == "http" && loopback) {
		return errors.New("管理服务必须使用 HTTPS，本机回环地址可使用 HTTP")
	}
	origin.Path = ""
	origin.RawPath = ""
	configDir, err := os.UserConfigDir()
	if err != nil {
		return err
	}
	dir := filepath.Join(configDir, "sahayi-node")
	if err := os.MkdirAll(dir, 0700); err != nil {
		return err
	}
	if _, err := os.Lstat(filepath.Join(dir, "registration.json")); !errors.Is(err, os.ErrNotExist) {
		if err != nil {
			return err
		}
		return errors.New("本机已保存节点凭证，请先在管理端撤销现有设备，再移除本机节点配置")
	}
	fmt.Printf("将设备 %q 配对到 %s。请输入该账号页面显示的配对码：", *name, origin)
	var code string
	if _, err := fmt.Fscan(os.Stdin, &code); err != nil {
		return err
	}
	platform := runtime.GOOS
	if platform == "darwin" {
		platform = "macos"
	}
	result, err := redeem(origin, strings.ToUpper(code), *name, platform)
	if err != nil {
		return err
	}
	if err := saveRegistration(dir, origin.String(), result); err != nil {
		return fmt.Errorf("无法保存设备凭证。请在管理端撤销设备 %s 后重试: %w", result.Device.ID, err)
	}
	fmt.Printf("已配对设备 %s\n", result.Device.ID)
	return nil
}

func redeem(origin *url.URL, code, name, platform string) (registration, error) {
	endpoint := origin.JoinPath("api", "remote", "v1", "pairings", "redeem")
	body, err := json.Marshal(map[string]string{"code": code, "name": name, "platform": platform})
	if err != nil {
		return registration{}, err
	}
	client := &http.Client{
		Timeout:       15 * time.Second,
		CheckRedirect: func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse },
	}
	res, err := client.Post(endpoint.String(), "application/json", bytes.NewReader(body))
	if err != nil {
		return registration{}, err
	}
	defer res.Body.Close()
	if res.StatusCode != http.StatusCreated {
		return registration{}, fmt.Errorf("设备配对失败，服务端返回 HTTP %d", res.StatusCode)
	}
	var result registration
	if err := json.NewDecoder(io.LimitReader(res.Body, 8192)).Decode(&result); err != nil {
		return registration{}, err
	}
	if result.Device.ID == "" || len(result.NodeToken) < 32 {
		return registration{}, errors.New("配对响应缺少设备标识或凭证")
	}
	return result, nil
}

func saveRegistration(dir, server string, result registration) error {
	file, err := os.CreateTemp(dir, "pairing-*.json")
	if err != nil {
		return err
	}
	defer os.Remove(file.Name())
	data := map[string]string{"server": server, "device_id": result.Device.ID, "node_token": result.NodeToken}
	encodeErr := json.NewEncoder(file).Encode(data)
	closeErr := file.Close()
	if err := errors.Join(encodeErr, closeErr); err != nil {
		return err
	}
	return os.Rename(file.Name(), filepath.Join(dir, "registration.json"))
}
