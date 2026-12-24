package main

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"flag"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"os"
	"os/exec"
	"os/signal"
	"path/filepath"
	"sync"
	"time"

	"github.com/coder/websocket"
	"github.com/coder/websocket/wsjson"
	managerpkg "sahayiai/remote/manager"
)

type nodeConfig struct {
	Server         string                               `json:"server"`
	DeviceID       string                               `json:"device_id"`
	Token          string                               `json:"node_token"`
	Workspaces     []string                             `json:"-"`
	AllowWrites    bool                                 `json:"-"`
	Task           []string                             `json:"-"`
	AllowReplies   bool                                 `json:"-"`
	Chats          *chatManager                         `json:"-"`
	Manager        *kettuBridge                         `json:"-"`
	ManagerCiphers map[string]*managerpkg.SessionCipher `json:"-"`
	ConfigPolicy   workspacePolicy                      `json:"-"`
}

type runtimeInfo struct {
	ID           string   `json:"id"`
	Driver       string   `json:"driver"`
	Status       string   `json:"status"`
	Capabilities []string `json:"capabilities"`
}

var errRevoked = errors.New("设备凭证无效，请重新配对")

func serve(args []string) error {
	flags := flag.NewFlagSet("serve", flag.ContinueOnError)
	allowWrites := flags.Bool("allow-writes", false, "允许远程保存授权工作区的文本文件")
	allowReplies := flags.Bool("allow-replies", false, "允许向授权工作区的编码助手发送消息")
	policyFile := flags.String("workspace-config-policy", "", `本机授权 JSON 文件：{"规范工作区绝对路径":{"MCP资源ID":"http://127.0.0.1:端口/mcp"}}，空映射仅允许文本配置`)
	kettuSecretFile := flags.String("kettu-secret-file", "", "仅本机读取的 Kettu 插件配对密钥文件（权限必须为 0600）")
	chats := newChatManager()
	flags.Func("allow-runtime", "授权一个聊天运行时（codex、claude-code、codebuddy、workbuddy），可重复指定", chats.authorize)
	var workspaces []string
	flags.Func("workspace", "授权远程查看的本机工作区，可重复指定", func(path string) error {
		if path == "" || len(workspaces) >= 12 {
			return errors.New("请输入有效的工作区，最多可授权 12 个")
		}
		workspaces = append(workspaces, path)
		return nil
	})
	if err := flags.Parse(args); err != nil {
		return err
	}
	var task []string
	if flags.NArg() != 0 {
		if !filepath.IsAbs(flags.Arg(0)) || len(workspaces) == 0 {
			return errors.New("本机预设任务需要授权工作区及可执行文件的绝对路径")
		}
		task = flags.Args()
	}
	root, err := os.UserConfigDir()
	if err != nil {
		return err
	}
	data, err := os.ReadFile(filepath.Join(root, "sahayi-node", "registration.json"))
	if err != nil {
		return fmt.Errorf("读取设备配对信息: %w", err)
	}
	var cfg nodeConfig
	if err := json.Unmarshal(data, &cfg); err != nil {
		return err
	}
	cfg.AllowWrites = *allowWrites
	cfg.AllowReplies = *allowReplies
	cfg.Task = task
	cfg.Chats = chats
	cfg.ManagerCiphers = make(map[string]*managerpkg.SessionCipher)
	for _, workspace := range workspaces {
		absolute, err := filepath.Abs(workspace)
		if err != nil {
			return err
		}
		resolved, err := filepath.EvalSymlinks(absolute)
		if err != nil {
			return err
		}
		info, err := os.Stat(resolved)
		if err != nil {
			return err
		}
		if !info.IsDir() {
			return errors.New("工作区必须是目录")
		}
		cfg.Workspaces = append(cfg.Workspaces, resolved)
	}
	cfg.ConfigPolicy, err = loadWorkspacePolicy(*policyFile, cfg.Workspaces)
	if err != nil {
		return err
	}
	if *kettuSecretFile != "" {
		secret, secretErr := readLocalPairingSecret(*kettuSecretFile)
		if secretErr != nil {
			return fmt.Errorf("读取 Kettu 本机配对密钥: %w", secretErr)
		}
		cfg.Manager = newKettuBridge(secret)
		if err := cfg.Manager.Start(); err != nil {
			return fmt.Errorf("启动 Kettu 本机连接器: %w", err)
		}
		defer cfg.Manager.Close()
	}
	if err := chats.openStore(filepath.Join(root, "sahayi-node", "sessions"), cfg); err != nil {
		return fmt.Errorf("打开节点会话: %w", err)
	}
	defer chats.closeStore()
	ctx, cancel := signal.NotifyContext(context.Background(), os.Interrupt)
	defer cancel()
	delay := time.Second
	for ctx.Err() == nil {
		started := time.Now()
		err := runSocket(ctx, cfg)
		if errors.Is(err, errRevoked) {
			return err
		}
		if ctx.Err() != nil {
			break
		}
		fmt.Fprintln(os.Stderr, "节点连接中断，将自动重连:", err)
		if time.Since(started) > time.Minute {
			delay = time.Second
		}
		select {
		case <-ctx.Done():
			return nil
		case <-time.After(delay):
		}
		if delay < 30*time.Second {
			delay *= 2
		}
	}
	return nil
}

func runSocket(ctx context.Context, cfg nodeConfig) error {
	origin, err := url.Parse(cfg.Server)
	if err != nil {
		return err
	}
	endpoint := origin.JoinPath("api", "remote", "v1", "devices", cfg.DeviceID, "connection-tickets")
	request, err := http.NewRequestWithContext(ctx, http.MethodPost, endpoint.String(), nil)
	if err != nil {
		return err
	}
	request.Header.Set("Authorization", "Bearer "+cfg.Token)
	client := &http.Client{Timeout: 10 * time.Second, CheckRedirect: func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse }}
	resp, err := client.Do(request)
	if err != nil {
		return err
	}
	defer resp.Body.Close()
	if resp.StatusCode == http.StatusUnauthorized {
		return errRevoked
	}
	if resp.StatusCode != http.StatusCreated {
		return fmt.Errorf("签发连接票据失败，HTTP %d", resp.StatusCode)
	}
	var ticket struct {
		Value     string `json:"ticket"`
		SocketURL string `json:"socket_url"`
	}
	if err = json.NewDecoder(io.LimitReader(resp.Body, 8192)).Decode(&ticket); err != nil {
		return err
	}
	_ = resp.Body.Close()
	socketURL, err := url.Parse(ticket.SocketURL)
	if err != nil {
		return err
	}
	if socketURL.Hostname() == "" || socketURL.User != nil || (socketURL.Scheme != "wss" && !(socketURL.Scheme == "ws" && origin.Scheme == "http" && socketURL.Host == origin.Host)) {
		return errors.New("中继地址必须使用安全连接")
	}
	handshake, cancel := context.WithTimeout(ctx, 10*time.Second)
	defer cancel()
	socket, _, err := websocket.Dial(handshake, ticket.SocketURL, &websocket.DialOptions{HTTPClient: client, Subprotocols: []string{"sahayi-remote-v1"}})
	if err != nil {
		return err
	}
	defer socket.CloseNow()
	socket.SetReadLimit(64 * 1024)
	if err = wsjson.Write(handshake, socket, map[string]any{"type": "auth", "version": 1, "ticket": ticket.Value}); err != nil {
		return err
	}
	var ready struct {
		Type     string `json:"type"`
		DeviceID string `json:"device_id"`
	}
	if err = wsjson.Read(handshake, socket, &ready); err != nil {
		return err
	}
	if ready.Type != "ready" || ready.DeviceID != cfg.DeviceID {
		return errors.New("中继设备标识不匹配")
	}
	if err = publishInventory(handshake, socket, cfg); err != nil {
		return err
	}
	cancel()
	fmt.Println("节点已连接")
	return receiveFrames(ctx, socket, cfg)
}

func publishInventory(ctx context.Context, socket *websocket.Conn, cfg nodeConfig) error {
	runtimes := installedRuntimes(cfg.DeviceID)
	workspaces, sessions := visibleSessions(cfg.DeviceID, "herdr-core", cfg.Workspaces, nil)
	if len(cfg.Workspaces) > 0 && runtimes[0].Status != "missing" {
		var snapshot struct {
			Terminals []herdrTerminal `json:"terminals"`
		}
		if err := herdrRPC(ctx, "terminal.list", map[string]bool{"all": true}, &snapshot); err == nil {
			workspaces, sessions = visibleSessions(cfg.DeviceID, "herdr-core", cfg.Workspaces, snapshot.Terminals)
			runtimes[0].Status = "available"
		}
	}
	for i := range workspaces {
		workspaces[i].Writable = cfg.AllowWrites
		workspaces[i].TaskAvailable = len(cfg.Task) > 0
	}
	if cfg.Chats != nil {
		sessions = append(cfg.Chats.inventory(runtimes, workspaces), sessions...)
	}
	frame, err := encodeInventory(runtimes, workspaces, sessions)
	if err != nil {
		return err
	}
	return socket.Write(ctx, websocket.MessageText, frame)
}

func encodeInventory(runtimes []runtimeInfo, workspaces []workspaceInfo, sessions []remoteSession) ([]byte, error) {
	for {
		frame, err := json.Marshal(map[string]any{
			"type": "inventory", "runtimes": runtimes, "workspaces": workspaces, "sessions": sessions,
		})
		if err != nil || len(frame) <= 8000 {
			return frame, err
		}
		if len(sessions) == 0 {
			return nil, errors.New("设备目录超出中继支持的大小")
		}
		sessions = sessions[:len(sessions)-1]
	}
}

func receiveFrames(ctx context.Context, socket *websocket.Conn, cfg nodeConfig) error {
	live, stop := context.WithCancel(ctx)
	var turns sync.WaitGroup
	defer func() { stop(); turns.Wait() }()
	go func() {
		timer := time.NewTicker(45 * time.Second)
		defer timer.Stop()
		for {
			select {
			case <-live.Done():
				return
			case <-timer.C:
				ping, done := context.WithTimeout(live, 8*time.Second)
				err := socket.Ping(ping)
				done()
				if err != nil {
					stop()
					return
				}
			}
		}
	}()
	var lastRefresh, lastRead time.Time
	taskSlot := make(chan struct{}, 1)
	var previousTask string
	for {
		var frame fileRequest
		if err := wsjson.Read(live, socket, &frame); err != nil {
			return err
		}
		switch frame.Type {
		case "manager_handshake":
			if !remoteSessionID.MatchString(frame.RequestID) {
				continue
			}
			private, public, err := managerpkg.NewHandshake()
			if err != nil {
				return err
			}
			cipher, err := managerpkg.DeriveSession(private, frame.ClientPub)
			if err != nil {
				continue
			}
			cfg.ManagerCiphers[frame.RequestID] = cipher
			if err := wsjson.Write(live, socket, map[string]any{"type": "manager_result", "request_id": frame.RequestID, "node_pub": public}); err != nil {
				return err
			}
			continue
		case "manager_request":
			if !remoteSessionID.MatchString(frame.RequestID) {
				continue
			}
			cipher := cfg.ManagerCiphers[frame.RequestID]
			if cipher == nil {
				continue
			}
			plain, err := cipher.Decrypt(frame.Nonce, frame.Ciphertext)
			if err != nil {
				continue
			}
			var req managerpkg.Request
			if json.Unmarshal(plain, &req) != nil {
				continue
			}
			var adapter managerpkg.Adapter
			if cfg.Manager != nil {
				adapter = cfg.Manager
			}
			result := managerpkg.Result{Error: "unsupported"}
			if adapter != nil {
				result = adapter.Execute(live, req)
			}
			resultJSON, _ := json.Marshal(result)
			nonce, sealed, err := cipher.Encrypt(resultJSON)
			if err != nil {
				return err
			}
			if err := wsjson.Write(live, socket, map[string]any{"type": "manager_result", "request_id": frame.RequestID, "nonce": nonce, "ciphertext": sealed}); err != nil {
				return err
			}
			delete(cfg.ManagerCiphers, frame.RequestID)
			continue
		case "session_create", "session_message", "session_history", "session_stop":
			if !remoteSessionID.MatchString(frame.RequestID) {
				continue
			}
			result, finish := cfg.Chats.prepare(live, cfg, frame)
			if finish != nil {
				turns.Add(1)
				go func() {
					defer turns.Done()
					result := finish()
					writeCtx, cancel := context.WithTimeout(live, 5*time.Second)
					defer cancel()
					if wsjson.Write(writeCtx, socket, result) != nil {
						stop()
					}
				}()
				continue
			}
			writeCtx, cancel := context.WithTimeout(live, 5*time.Second)
			err := wsjson.Write(writeCtx, socket, result)
			if err == nil && result["error"] == nil && (frame.Type == "session_create" || frame.Type == "session_stop") {
				err = publishInventory(writeCtx, socket, cfg)
			}
			cancel()
			if err != nil {
				return err
			}
			continue
		case "session_reply":
			if !remoteSessionID.MatchString(frame.RequestID) {
				continue
			}
			replyCtx, cancel := context.WithTimeout(live, 8*time.Second)
			err := wsjson.Write(replyCtx, socket, sessionReply(replyCtx, cfg, frame))
			cancel()
			if err != nil {
				return err
			}
			continue
		case "task_run":
			if !remoteSessionID.MatchString(frame.RequestID) {
				continue
			}
			select {
			case taskSlot <- struct{}{}:
				if frame.RequestID == previousTask {
					<-taskSlot
					continue
				}
				previousTask = frame.RequestID
				go func(req fileRequest) {
					defer func() { <-taskSlot }()
					result := workspaceTask(live, cfg, req)
					writeCtx, cancel := context.WithTimeout(live, 5*time.Second)
					defer cancel()
					_ = wsjson.Write(writeCtx, socket, result)
				}(frame)
			default:
				if err := wsjson.Write(live, socket, map[string]any{"type": "file_result", "request_id": frame.RequestID, "error": "busy"}); err != nil {
					return err
				}
			}
			continue
		case "file_list", "file_read", "file_write":
			if !remoteSessionID.MatchString(frame.RequestID) {
				continue
			}
			writeCtx, cancel := context.WithTimeout(live, 5*time.Second)
			err := wsjson.Write(writeCtx, socket, workspaceFile(cfg, frame))
			cancel()
			if err != nil {
				return err
			}
			continue
		}
		if frame.Type == "resume" && len(cfg.Workspaces) > 0 && time.Since(lastRead) >= time.Second {
			lastRead = time.Now()
			readCtx, cancel := context.WithTimeout(live, 7*time.Second)
			err := publishScreen(readCtx, socket, cfg, frame.SessionID)
			cancel()
			if err != nil {
				return err
			}
			continue
		}
		if frame.Type != "refresh_inventory" || time.Since(lastRefresh) < time.Second {
			continue
		}
		lastRefresh = time.Now()
		refresh, cancel := context.WithTimeout(live, 5*time.Second)
		err := publishInventory(refresh, socket, cfg)
		cancel()
		if err != nil {
			return err
		}
	}
}

func installedRuntimes(device string) []runtimeInfo {
	binaries := []struct{ driver, command string }{
		{"herdr-core", "hc"}, {"herdr-tui", "herdr"}, {"codex", "codex"}, {"claude-code", "claude"}, {"workbuddy", "buddy"}, {"codebuddy", "codebuddy"},
	}
	out := make([]runtimeInfo, 0, len(binaries))
	for _, binary := range binaries {
		status := "missing"
		if _, err := exec.LookPath(binary.command); err == nil {
			status = "unavailable"
		}
		out = append(out, runtimeInfo{stableID(device + "/" + binary.driver), binary.driver, status, []string{}})
	}
	return out
}

func stableID(value string) string {
	key := sha256.Sum256([]byte(value))
	key[6] = key[6]&15 | 64
	key[8] = key[8]&63 | 128
	str := hex.EncodeToString(key[:16])
	return str[:8] + "-" + str[8:12] + "-" + str[12:16] + "-" + str[16:20] + "-" + str[20:]
}
