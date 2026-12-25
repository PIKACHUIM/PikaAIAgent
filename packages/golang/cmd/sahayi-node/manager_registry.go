package main

import (
	"context"
	"errors"
	"flag"
	"net/url"
	"os"
	"path/filepath"
	"regexp"
	"sort"
	"strconv"
	"strings"

	"sahayiai/remote/manager"
)

type managerOptions struct {
	trustRelay, legacy, allowModelSwitch        bool
	modelConfig, magpieURL                      string
	secretFile, pairingSource, ovisCLI, orcaCLI string
	instances                                   []managerSpec
}
type managerSpec struct {
	id, provider, source, workspace string
	port                            int
}

var instanceID = regexp.MustCompile(`^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$`)

func (o *managerOptions) add(value string) error {
	parts := strings.SplitN(value, ",", 4)
	if len(parts) != 4 || !instanceID.MatchString(parts[0]) || parts[2] == "" || parts[3] == "" || len(o.instances) >= 32 {
		return errors.New("invalid_manager")
	}
	s := managerSpec{id: parts[0], provider: parts[1], source: parts[2], workspace: parts[3]}
	switch s.provider {
	case "kettu":
		port, err := strconv.Atoi(parts[2])
		if err != nil || port < 1 || port > 65535 {
			return errors.New("invalid_port")
		}
		s.source, s.port, s.workspace = parts[3], port, ""
	case "ovis", "orca":
	default:
		return errors.New("unsupported_provider")
	}
	o.instances = append(o.instances, s)
	return nil
}
func managerFlags(flags *flag.FlagSet) *managerOptions {
	o := new(managerOptions)
	flags.StringVar(&o.modelConfig, "model-config", "", "本机模型配置文件")
	flags.StringVar(&o.magpieURL, "magpie-url", "", "本机 Magpie 地址")
	flags.BoolVar(&o.allowModelSwitch, "allow-model-switch", false, "允许切换已授权模型配置")
	flags.Func("manager", "本机登记实例（可重复）：ID,kettu,端口,密钥文件或 env:变量名；ID,ovis或orca,CLI绝对路径,工作区绝对路径", o.add)
	flags.StringVar(&o.pairingSource, "manager-pairing-key-file", "", "本机 0600 密钥文件或 env:SAHAYI_MANAGER_PAIRING_KEY")
	flags.StringVar(&o.ovisCLI, "ovis-cli", "", "Ovis CLI 绝对路径，需指定一个 --workspace")
	flags.StringVar(&o.orcaCLI, "orca-cli", "", "Orca CLI 绝对路径，需指定一个 --workspace")
	flags.BoolVar(&o.trustRelay, "trust-relay", false, "仅在 HTTPS 下显式信任中继的身份认证（不使用配对密钥）")
	flags.BoolVar(&o.legacy, "allow-legacy", false, "授权旧版明文接口（需 --trust-relay）")
	flags.StringVar(&o.secretFile, "kettu-secret-file", "", "本机 Kettu 配对文件或 env:SAHAYI_KETTU_SECRET")
	return o
}

type managerInstance struct {
	provider string
	adapter  manager.Adapter
}
type managerRegistry map[string]managerInstance

// Shared workspace files can be read or modified remotely. Never use them as pairing material.
func nodePairingSecret(source string, workspaces []string) (string, error) {
	if !strings.HasPrefix(source, "env:") && len(workspaces) > 0 {
		path, err := filepath.Abs(source)
		if err != nil {
			return "", errors.New("secret_unavailable")
		}
		dir, err := filepath.EvalSymlinks(filepath.Dir(path))
		if err != nil {
			return "", errors.New("secret_unavailable")
		}
		for _, root := range workspaces {
			if rel, err := filepath.Rel(root, filepath.Join(dir, filepath.Base(path))); err == nil && filepath.IsLocal(rel) {
				return "", errors.New("secret_permissions")
			}
		}
	}
	return readLocalPairingSecret(source)
}

func (o *managerOptions) configure(cfg *nodeConfig) error {
	const name = "SAHAYI_MANAGER_PAIRING_KEY"
	key := os.Getenv(name)
	_ = os.Unsetenv(name)
	if o.trustRelay {
		if o.pairingSource != "" || key != "" {
			return errors.New("不能同时启用 --trust-relay 与 Manager 配对密钥")
		}
		origin, err := url.Parse(cfg.Server)
		if err != nil || origin.Scheme != "https" || origin.Hostname() == "" {
			return errors.New("Cloud Readable 需要 HTTPS")
		}
	} else {
		if o.legacy {
			return errors.New("旧版明文接口需要显式 --trust-relay")
		}
		if o.pairingSource != "" && o.pairingSource != "env:"+name {
			if strings.HasPrefix(o.pairingSource, "env:") {
				return errors.New("secret_permissions")
			}
			var err error
			key, err = nodePairingSecret(o.pairingSource, cfg.Workspaces)
			if err != nil {
				return err
			}
		}
		if !localSecretPattern.MatchString(key) {
			return errors.New("需要 64 位小写十六进制 Manager 密钥，或显式 --trust-relay")
		}
		cfg.PairingKey = key
	}
	cfg.AllowLegacy = o.legacy
	cfg.TrustRelay = o.trustRelay
	return nil
}
func (o *managerOptions) start(cfg *nodeConfig) error {
	r, writable := cfg.Managers, cfg.AllowReplies
	specs := o.instances
	for provider, binary := range map[string]string{"ovis": o.ovisCLI, "orca": o.orcaCLI} {
		if binary == "" {
			continue
		}
		if len(cfg.Workspaces) != 1 {
			return errors.New("--ovis-cli 和 --orca-cli 需指定唯一 --workspace；多实例请用 --manager")
		}
		specs = append(specs, managerSpec{id: provider, provider: provider, source: binary, workspace: cfg.Workspaces[0]})
	}
	if o.secretFile != "" {
		specs = append(specs, managerSpec{id: "kettu", provider: "kettu", port: kettuBridgeDefaultPort, source: o.secretFile})
	}
	secrets := map[string]bool{cfg.PairingKey: true}
	for _, s := range specs {
		if _, exists := r[s.id]; exists {
			return errors.New("duplicate_manager")
		}
		var adapter manager.Adapter
		if s.provider == "kettu" {
			secret, err := nodePairingSecret(s.source, cfg.Workspaces)
			if err != nil {
				return err
			}
			if secrets[secret] {
				return errors.New("duplicate_pairing_secret")
			}
			secrets[secret] = true
			b := newKettuBridge(secret)
			if err = b.StartAt(s.port); err != nil {
				return err
			}
			adapter = b
		} else {
			external, err := manager.NewExternal(s.provider, s.source, s.workspace, writable)
			if err != nil {
				return err
			}
			adapter = external
		}
		r[s.id] = managerInstance{s.provider, adapter}
	}
	if err := o.registerLocal(cfg); err != nil {
		return err
	}
	return o.registerModels(cfg)
}
func (r managerRegistry) close() {
	for _, i := range r {
		if b, ok := i.adapter.(*kettuBridge); ok {
			b.Close()
		}
	}
}
func (r managerRegistry) register(id, provider string, adapter manager.Adapter) error {
	if !instanceID.MatchString(id) || provider == "" || adapter == nil {
		return errors.New("invalid_manager")
	}
	if _, exists := r[id]; exists {
		return errors.New("duplicate_manager")
	}
	r[id] = managerInstance{provider, adapter}
	return nil
}
func writableAction(action string) bool {
	return action == "session.send" || action == "session.start" || action == "session.stop"
}
func (r managerRegistry) dispatch(ctx context.Context, req manager.Request, writable bool) manager.Result {
	if err := req.Validate(); err != nil {
		return manager.Result{Error: err.Error()}
	}
	if req.Action == "manager.list" {
		var out manager.Result
		for id, i := range r {
			m := manager.Manifest{ID: id, Name: id, Provider: i.provider, Version: "1", Status: "online", Capabilities: []string{}}
			if named, ok := i.adapter.(interface{ DisplayName() string }); ok {
				if name := strings.TrimSpace(named.DisplayName()); name != "" {
					m.Name = name
				}
			}
			if b, ok := i.adapter.(*kettuBridge); ok && !b.Online() {
				m.Status = "offline"
			} else {
				for _, c := range i.adapter.Capabilities() {
					if writable || !writableAction(c) {
						m.Capabilities = append(m.Capabilities, c)
					}
				}
			}
			out.Managers = append(out.Managers, m)
		}
		sort.Slice(out.Managers, func(i, j int) bool { return out.Managers[i].ID < out.Managers[j].ID })
		return out
	}
	i, ok := r[req.ManagerID]
	if !ok {
		return manager.Result{Error: "not_found"}
	}
	if (!writable || req.Mode == "plan") && writableAction(req.Action) {
		return manager.Result{Error: "permission_denied"}
	}
	if !containsCapability(i.adapter.Capabilities(), req.Action) {
		return manager.Result{Error: "unsupported"}
	}
	result := i.adapter.Execute(ctx, req)
	if errors.Is(ctx.Err(), context.DeadlineExceeded) {
		return manager.Result{Error: "timeout"}
	}
	return result
}
