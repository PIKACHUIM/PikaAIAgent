// Package modelhub provides a local-only model catalog, routing and configuration
// adapter for Sahayi Manager. It speaks Magpie's documented read-only gateway
// API and executes the official Magpie CLI when an operator explicitly asks it
// to do so. It never discovers or edits an Agent's private configuration files.
package modelhub

import (
	"context"
	"crypto/rand"
	"encoding/base64"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"net/netip"
	"net/url"
	"os"
	"os/exec"
	"path"
	"path/filepath"
	"regexp"
	"sort"
	"strings"
	"sync"
	"time"
)

var (
	ErrConfirmationRequired = errors.New("modelhub: explicit user confirmation is required")
	ErrSecretNotAuthorized  = errors.New("modelhub: secret use requires explicit authorization")
)

// Gateway is a client for a running Magpie local gateway. BaseURL must point to
// the gateway root (for example http://127.0.0.1:3425), not its /v1 prefix.
type Gateway struct {
	BaseURL string
	AppID   string
	APIKey  string
	Client  *http.Client
}

type GatewayInfo struct {
	Name    string `json:"name"`
	Version string `json:"version"`
}

type Model struct {
	ID                 string           `json:"id"`
	Name               string           `json:"name,omitempty"`
	DisplayName        string           `json:"display_name,omitempty"`
	OwnedBy            string           `json:"owned_by,omitempty"`
	Reasoning          bool             `json:"reasoning,omitempty"`
	ReasoningLevels    []string         `json:"reasoning_levels,omitempty"`
	SupportedReasoning []map[string]any `json:"supported_reasoning_levels,omitempty"`
	ContextWindow      int64            `json:"context_window,omitempty"`
	MaxOutputTokens    int64            `json:"max_output_tokens,omitempty"`
	Modalities         map[string]any   `json:"modalities,omitempty"`
	Kind               string           `json:"kind,omitempty"`
}

type RouteSnapshot struct {
	Session  string          `json:"session,omitempty"`
	Sequence int64           `json:"seq,omitempty"`
	Route    json.RawMessage `json:"route"`
}

type UsageSummary struct {
	Calls      int       `json:"calls"`
	Errors     int       `json:"errors"`
	Retried    int       `json:"retried,omitempty"`
	Canceled   int       `json:"canceled,omitempty"`
	Input      int       `json:"input"`
	Output     int       `json:"output"`
	CacheRead  int       `json:"cache_read"`
	CacheWrite int       `json:"cache_write"`
	Cost       float64   `json:"cost,omitempty"`
	Period     any       `json:"period,omitempty"`
	Since      time.Time `json:"since,omitempty"`
}

type Quota struct {
	Provider string        `json:"provider,omitempty"`
	Kind     string        `json:"kind,omitempty"`
	Pin      string        `json:"pin,omitempty"`
	Plan     string        `json:"plan,omitempty"`
	On       bool          `json:"on"`
	Windows  []QuotaWindow `json:"windows,omitempty"`
}

type QuotaWindow struct {
	Name      string  `json:"name,omitempty"`
	Used      float64 `json:"used,omitempty"`
	Remaining float64 `json:"remaining,omitempty"`
	ResetsAt  string  `json:"resetsAt,omitempty"`
}

func NewGateway(baseURL string, client *http.Client) (*Gateway, error) {
	u, err := url.Parse(strings.TrimSpace(baseURL))
	if err != nil || (u.Scheme != "http" && u.Scheme != "https") || u.Host == "" || u.User != nil || u.RawQuery != "" || u.Fragment != "" {
		return nil, errors.New("modelhub: gateway URL must be an HTTP(S) origin without credentials, query, or fragment")
	}
	if err := requireLoopbackGateway(u.String()); err != nil {
		return nil, err
	}
	u.Path = strings.TrimSuffix(strings.TrimSuffix(u.Path, "/"), "/v1")
	if u.Path == "/" {
		u.Path = ""
	}
	if client == nil {
		client = &http.Client{Timeout: 10 * time.Second}
	}
	clientCopy := *client
	clientCopy.CheckRedirect = func(_ *http.Request, _ []*http.Request) error { return http.ErrUseLastResponse }
	return &Gateway{BaseURL: strings.TrimRight(u.String(), "/"), Client: &clientCopy}, nil
}

func (g *Gateway) request(ctx context.Context, method, path string, query url.Values, dst any) error {
	if g == nil || g.Client == nil {
		return errors.New("modelhub: gateway is not initialized")
	}
	if err := requireLoopbackGateway(g.BaseURL); err != nil {
		return err
	}
	u, err := url.Parse(g.BaseURL + path)
	if err != nil {
		return err
	}
	u.RawQuery = query.Encode()
	req, err := http.NewRequestWithContext(ctx, method, u.String(), nil)
	if err != nil {
		return err
	}
	if g.APIKey != "" {
		req.Header.Set("Authorization", "Bearer "+g.APIKey)
	}
	if g.AppID != "" {
		req.Header.Set("User-Agent", g.AppID)
	}
	resp, err := g.Client.Do(req)
	if err != nil {
		return err
	}
	defer resp.Body.Close()
	body, err := io.ReadAll(io.LimitReader(resp.Body, 8<<20))
	if err != nil {
		return err
	}
	if resp.StatusCode < 200 || resp.StatusCode > 299 {
		return fmt.Errorf("modelhub: gateway returned HTTP %d", resp.StatusCode)
	}
	if dst == nil || len(body) == 0 {
		return nil
	}
	if err := json.Unmarshal(body, dst); err != nil {
		return fmt.Errorf("modelhub: invalid gateway response: %w", err)
	}
	return nil
}

func (g *Gateway) Discover(ctx context.Context) (GatewayInfo, error) {
	if err := requireLoopbackGateway(g.BaseURL); err != nil {
		return GatewayInfo{}, err
	}
	var out GatewayInfo
	err := g.request(ctx, http.MethodGet, "/api/hello", nil, &out)
	if err == nil && !strings.EqualFold(out.Name, "magpie") {
		return GatewayInfo{}, errors.New("modelhub: endpoint did not identify as Magpie")
	}
	return out, err
}

func requireLoopbackGateway(raw string) error {
	u, err := url.Parse(raw)
	if err != nil {
		return errors.New("modelhub: invalid gateway URL")
	}
	host := strings.Trim(u.Hostname(), "[]")
	if strings.EqualFold(host, "localhost") {
		return nil
	}
	ip, err := netip.ParseAddr(host)
	if err != nil || !ip.IsLoopback() {
		return errors.New("modelhub: gateway access is limited to localhost")
	}
	return nil
}

func (g *Gateway) Models(ctx context.Context, kinds ...string) ([]Model, error) {
	q := url.Values{}
	if len(kinds) > 0 {
		q.Set("kind", strings.Join(kinds, ","))
	}
	var envelope struct {
		Data []Model `json:"data"`
	}
	if err := g.request(ctx, http.MethodGet, "/v1/models", q, &envelope); err != nil {
		return nil, err
	}
	return envelope.Data, nil
}

func (g *Gateway) Route(ctx context.Context, session string) (RouteSnapshot, error) {
	if strings.TrimSpace(session) == "" {
		return RouteSnapshot{}, errors.New("modelhub: session is required")
	}
	q := url.Values{}
	q.Set("session", session)
	var out RouteSnapshot
	return out, g.request(ctx, http.MethodGet, "/v1/magpie/route", q, &out)
}

func (g *Gateway) Quotas(ctx context.Context) ([]Quota, error) {
	var envelope struct {
		Data []Quota `json:"data"`
	}
	if err := g.request(ctx, http.MethodGet, "/v1/magpie/quotas", nil, &envelope); err != nil {
		return nil, err
	}
	return envelope.Data, nil
}

func (g *Gateway) Usage(ctx context.Context, period string) (UsageSummary, error) {
	q := url.Values{}
	if period != "" {
		q.Set("period", period)
	}
	var out UsageSummary
	return out, g.request(ctx, http.MethodGet, "/v1/magpie/usage", q, &out)
}

// CommandRunner invokes a local executable without a shell. The output is
// returned to the caller but is never logged by this package.
type CommandRunner struct {
	Binary string
	Exec   func(context.Context, string, ...string) ([]byte, error)
}

func NewCommandRunner(binary string) CommandRunner {
	return CommandRunner{Binary: binary, Exec: func(ctx context.Context, bin string, args ...string) ([]byte, error) {
		return exec.CommandContext(ctx, bin, args...).CombinedOutput()
	}}
}

func (r CommandRunner) Run(ctx context.Context, args ...string) ([]byte, error) {
	if strings.TrimSpace(r.Binary) == "" || r.Exec == nil {
		return nil, errors.New("modelhub: CLI binary is not configured")
	}
	out, err := r.Exec(ctx, r.Binary, args...)
	if err != nil {
		return nil, fmt.Errorf("modelhub: Magpie CLI failed: %w", err)
	}
	return out, nil
}

type ProviderSpec struct {
	ID       string
	Endpoint string
	Models   []string
	Fallback []string
}

type RoutingGroupSpec struct {
	ID      string
	Models  []string
	Routing string
	Stays   string
	Pick    string
}

// MagpieCLI wraps documented, user-invoked Magpie commands. It intentionally
// does not accept API key material; users add credentials in Magpie itself.
type MagpieCLI struct{ Runner CommandRunner }

func (m MagpieCLI) Providers(ctx context.Context) ([]byte, error) {
	return m.Runner.Run(ctx, "providers")
}
func (m MagpieCLI) Groups(ctx context.Context) ([]byte, error) {
	return m.Runner.Run(ctx, "groups")
}

func (m MagpieCLI) AddProvider(ctx context.Context, spec ProviderSpec, confirmed bool) ([]byte, error) {
	if !confirmed {
		return nil, ErrConfirmationRequired
	}
	if !validAtom(spec.ID) || strings.TrimSpace(spec.Endpoint) == "" {
		return nil, errors.New("modelhub: provider ID and endpoint are required")
	}
	if err := validateEndpoint(spec.Endpoint); err != nil {
		return nil, err
	}
	args := []string{"provider", "add", spec.ID, "id=" + spec.ID, "url=" + spec.Endpoint}
	if len(spec.Models) > 0 {
		if err := validateAtoms(spec.Models); err != nil {
			return nil, errors.New("modelhub: invalid provider model list")
		}
		args = append(args, "models="+strings.Join(spec.Models, ","))
	}
	if len(spec.Fallback) > 0 {
		if err := validateAtoms(spec.Fallback); err != nil {
			return nil, errors.New("modelhub: invalid provider fallback list")
		}
	}
	out, err := m.Runner.Run(ctx, args...)
	if err != nil {
		return nil, err
	}
	if len(spec.Fallback) > 0 {
		args := append([]string{"provider", "fallback", spec.ID}, spec.Fallback...)
		if _, err := m.Runner.Run(ctx, args...); err != nil {
			return nil, err
		}
	}
	return out, nil
}

func (m MagpieCLI) SetGroup(ctx context.Context, spec RoutingGroupSpec, confirmed bool) ([]byte, error) {
	if !confirmed {
		return nil, ErrConfirmationRequired
	}
	if !validAtom(spec.ID) || len(spec.Models) == 0 {
		return nil, errors.New("modelhub: group ID and at least one model are required")
	}
	if err := validateAtoms(spec.Models); err != nil {
		return nil, errors.New("modelhub: invalid routing model list")
	}
	if spec.Stays != "" && spec.Stays != "session" {
		return nil, errors.New("modelhub: unsupported session affinity mode")
	}
	if !validRouting(spec.Routing) {
		return nil, errors.New("modelhub: unsupported routing mode")
	}
	if spec.Routing == "manual" {
		if !validAtom(spec.Pick) {
			return nil, errors.New("modelhub: manual routing requires a picked model")
		}
		found := false
		for _, model := range spec.Models {
			if model == spec.Pick {
				found = true
			}
		}
		if !found {
			return nil, errors.New("modelhub: picked model must belong to the routing group")
		}
	} else if spec.Pick != "" {
		return nil, errors.New("modelhub: pick is only valid for manual routing")
	}
	args := []string{"group", "add", spec.ID, "models=" + strings.Join(spec.Models, ","), "routing=" + spec.Routing}
	if spec.Pick != "" {
		args = append(args, "pick="+spec.Pick)
	}
	if spec.Stays != "" {
		args = append(args, "stays="+spec.Stays)
	}
	return m.Runner.Run(ctx, args...)
}

// AddIntentRule asks Magpie's own routing engine to classify turns and try
// the selected model first. No message text or user prompt leaves this process.
func (m MagpieCLI) AddIntentRule(ctx context.Context, group, intent, model, classifier string, confirmed bool) ([]byte, error) {
	if !confirmed {
		return nil, ErrConfirmationRequired
	}
	if !validAtom(group) || strings.TrimSpace(intent) == "" || strings.TrimSpace(model) == "" || !validAtom(classifier) {
		return nil, errors.New("modelhub: group, intent, model, and classifier are required")
	}
	if err := validateAtoms(strings.Split(model, ",")); err != nil {
		return nil, errors.New("modelhub: invalid intent route model list")
	}
	if strings.ContainsAny(intent, "\r\n\\\x00") || strings.ContainsAny(group+model+classifier, " \t\r\n\\\x00") {
		return nil, errors.New("modelhub: invalid routing rule value")
	}
	return m.Runner.Run(ctx, "group", "rule", "add", group, "use="+model, "intent="+intent, "classifier="+classifier)
}

// SetAccountCap delegates account limits to Magpie. pin is the public
// provider/account identifier; it is not a credential. A cap of zero leaves no allowance.
func (m MagpieCLI) SetAccountCap(ctx context.Context, pin string, percent int, confirmed bool) ([]byte, error) {
	if !confirmed {
		return nil, ErrConfirmationRequired
	}
	if percent < 0 || percent > 100 {
		return nil, errors.New("modelhub: quota cap must be between 0 and 100")
	}
	provider, account, ok := strings.Cut(pin, "/")
	if !ok || !validAtom(provider) || !validAtom(account) {
		return nil, errors.New("modelhub: quota pin must be provider/account")
	}
	return m.Runner.Run(ctx, "provider", "account-cap", provider, account, fmt.Sprint(percent))
}

func validAtom(v string) bool {
	return strings.TrimSpace(v) != "" && !strings.ContainsAny(v, ", \t\r\n\\\x00")
}

func validateAtoms(values []string) error {
	for _, value := range values {
		if !validAtom(value) {
			return errors.New("invalid identifier")
		}
	}
	return nil
}

func validRouting(v string) bool {
	switch v {
	case "order", "smart", "usage", "pace", "rotate", "weight", "manual":
		return true
	default:
		return false
	}
}

func validateEndpoint(raw string) error {
	u, err := url.Parse(raw)
	if err != nil || (u.Scheme != "http" && u.Scheme != "https") || u.Host == "" || u.User != nil || u.RawQuery != "" || u.Fragment != "" {
		return errors.New("modelhub: provider endpoint must be an HTTP(S) URL")
	}
	return nil
}

// Profile is Sahayi's explicit, portable composition. It contains metadata and
// references, not secrets or paths to private Agent stores.
type Profile struct {
	ID        string            `json:"id"`
	Name      string            `json:"name"`
	Providers []ProviderConfig  `json:"providers,omitempty"`
	MCP       []MCPConfig       `json:"mcp,omitempty"`
	Skills    []SkillConfig     `json:"skills,omitempty"`
	Prompts   []PromptConfig    `json:"prompts,omitempty"`
	Agents    map[string]string `json:"agents,omitempty"`
	Routing   []RoutingGroup    `json:"routing,omitempty"`
}
type ProviderConfig struct {
	ID        string   `json:"id"`
	Name      string   `json:"name"`
	Endpoint  string   `json:"endpoint,omitempty"`
	Models    []string `json:"models,omitempty"`
	SecretRef string   `json:"secret_ref,omitempty"`
}
type MCPConfig struct {
	ID     string          `json:"id"`
	Apps   []string        `json:"apps"`
	Config json.RawMessage `json:"config"`
}
type SkillConfig struct {
	ID         string `json:"id"`
	Repository string `json:"repository"`
	Directory  string `json:"directory,omitempty"`
	Branch     string `json:"branch,omitempty"`
}
type PromptConfig struct {
	ID      string `json:"id"`
	App     string `json:"app"`
	Name    string `json:"name"`
	Content string `json:"content"`
}
type RoutingGroup struct {
	ID      string   `json:"id"`
	Models  []string `json:"models"`
	Routing string   `json:"routing"`
	Stays   string   `json:"stays,omitempty"`
}
type configFile struct {
	Version       int       `json:"version"`
	ActiveProfile string    `json:"active_profile,omitempty"`
	Profiles      []Profile `json:"profiles"`
	UpdatedAt     time.Time `json:"updated_at"`
}

type Store struct {
	path string
	mu   sync.Mutex
}

func OpenStore(path string) (*Store, error) {
	if strings.TrimSpace(path) == "" || filepath.Base(path) == "." || filepath.Base(path) == string(filepath.Separator) {
		return nil, errors.New("modelhub: an explicit store path is required")
	}
	absolute, err := filepath.Abs(path)
	if err != nil {
		return nil, errors.New("modelhub: invalid store path")
	}
	if !strings.EqualFold(filepath.Base(absolute), "models.json") || !strings.EqualFold(filepath.Base(filepath.Dir(absolute)), "sahayi") {
		return nil, errors.New("modelhub: store must be a Sahayi-owned sahayi/models.json file, not an Agent configuration")
	}
	return &Store{path: absolute}, nil
}
func (s *Store) validatePath() error {
	for current := filepath.Dir(s.path); ; current = filepath.Dir(current) {
		info, err := os.Lstat(current)
		if err == nil && info.Mode()&os.ModeSymlink != 0 {
			return errors.New("modelhub: symlinked configuration directories are not allowed")
		}
		if err != nil && !errors.Is(err, os.ErrNotExist) {
			return errors.New("modelhub: configuration path cannot be inspected")
		}
		parent := filepath.Dir(current)
		if parent == current {
			break
		}
	}
	info, err := os.Lstat(s.path)
	if errors.Is(err, os.ErrNotExist) {
		return nil
	}
	if err != nil {
		return errors.New("modelhub: configuration file cannot be inspected")
	}
	if info.Mode()&os.ModeSymlink != 0 || !info.Mode().IsRegular() {
		return errors.New("modelhub: configuration path must be a regular Sahayi-owned file")
	}
	return nil
}
func (s *Store) load() (configFile, error) {
	if err := s.validatePath(); err != nil {
		return configFile{}, err
	}
	b, err := os.ReadFile(s.path)
	if errors.Is(err, os.ErrNotExist) {
		return configFile{Version: 1, Profiles: []Profile{}}, nil
	}
	if err != nil {
		return configFile{}, err
	}
	var c configFile
	if err := json.Unmarshal(b, &c); err != nil {
		return configFile{}, fmt.Errorf("modelhub: invalid store: %w", err)
	}
	if c.Version == 0 {
		c.Version = 1
	}
	serialized, err := json.Marshal(c)
	if err != nil {
		return configFile{}, err
	}
	if err := rejectEmbeddedSecrets(serialized); err != nil {
		return configFile{}, err
	}
	return c, nil
}
func (s *Store) save(c configFile) error {
	c.Version = 1
	c.UpdatedAt = time.Now().UTC()
	b, err := json.MarshalIndent(c, "", "  ")
	if err != nil {
		return err
	}
	if err := rejectEmbeddedSecrets(b); err != nil {
		return err
	}
	if err := os.MkdirAll(filepath.Dir(s.path), 0700); err != nil {
		return err
	}
	if err := s.validatePath(); err != nil {
		return err
	}
	nonce := make([]byte, 8)
	if _, err := rand.Read(nonce); err != nil {
		return err
	}
	tmp := filepath.Join(filepath.Dir(s.path), "."+filepath.Base(s.path)+"."+base64.RawURLEncoding.EncodeToString(nonce)+".tmp")
	if err := os.WriteFile(tmp, append(b, '\n'), 0600); err != nil {
		return err
	}
	if err := os.Rename(tmp, s.path); err != nil {
		_ = os.Remove(tmp)
		return err
	}
	return nil
}
func (s *Store) Config() (map[string]Profile, string, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	c, err := s.load()
	if err != nil {
		return nil, "", err
	}
	out := make(map[string]Profile, len(c.Profiles))
	for _, p := range c.Profiles {
		out[p.ID] = p
	}
	return out, c.ActiveProfile, nil
}
func (s *Store) UpsertProfile(p Profile, confirmed bool) error {
	if !confirmed {
		return ErrConfirmationRequired
	}
	if strings.TrimSpace(p.ID) == "" {
		return errors.New("modelhub: profile ID is required")
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	c, err := s.load()
	if err != nil {
		return err
	}
	for i := range c.Profiles {
		if c.Profiles[i].ID == p.ID {
			c.Profiles[i] = p
			return s.save(c)
		}
	}
	c.Profiles = append(c.Profiles, p)
	return s.save(c)
}
func (s *Store) Switch(id string, confirmed bool) error {
	if !confirmed {
		return ErrConfirmationRequired
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	c, err := s.load()
	if err != nil {
		return err
	}
	for _, p := range c.Profiles {
		if p.ID == id {
			c.ActiveProfile = id
			return s.save(c)
		}
	}
	return fmt.Errorf("modelhub: profile %q not found", id)
}
func (s *Store) Backfill(id string, patch Profile, confirmed bool) error {
	if !confirmed {
		return ErrConfirmationRequired
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	c, err := s.load()
	if err != nil {
		return err
	}
	for i := range c.Profiles {
		if c.Profiles[i].ID != id {
			continue
		}
		c.Profiles[i] = mergeProfile(c.Profiles[i], patch)
		return s.save(c)
	}
	return fmt.Errorf("modelhub: profile %q not found", id)
}
func mergeProfile(dst, patch Profile) Profile {
	if patch.Name != "" {
		dst.Name = patch.Name
	}
	dst.Providers = mergeProviders(dst.Providers, patch.Providers)
	dst.MCP = mergeMCP(dst.MCP, patch.MCP)
	dst.Skills = mergeSkills(dst.Skills, patch.Skills)
	dst.Prompts = mergePrompts(dst.Prompts, patch.Prompts)
	dst.Routing = mergeRouting(dst.Routing, patch.Routing)
	if len(patch.Agents) > 0 {
		if dst.Agents == nil {
			dst.Agents = map[string]string{}
		}
		for k, v := range patch.Agents {
			dst.Agents[k] = v
		}
	}
	return dst
}
func mergeProviders(dst, patch []ProviderConfig) []ProviderConfig {
	by := map[string]int{}
	for i, v := range dst {
		by[v.ID] = i
	}
	for _, v := range patch {
		if i, ok := by[v.ID]; ok {
			dst[i] = v
		} else {
			dst = append(dst, v)
		}
	}
	return dst
}
func mergeMCP(dst, patch []MCPConfig) []MCPConfig {
	by := map[string]int{}
	for i, v := range dst {
		by[v.ID] = i
	}
	for _, v := range patch {
		if i, ok := by[v.ID]; ok {
			dst[i] = v
		} else {
			dst = append(dst, v)
		}
	}
	return dst
}
func mergeSkills(dst, patch []SkillConfig) []SkillConfig {
	by := map[string]int{}
	for i, v := range dst {
		by[v.ID] = i
	}
	for _, v := range patch {
		if i, ok := by[v.ID]; ok {
			dst[i] = v
		} else {
			dst = append(dst, v)
		}
	}
	return dst
}
func mergePrompts(dst, patch []PromptConfig) []PromptConfig {
	by := map[string]int{}
	for i, v := range dst {
		by[v.ID] = i
	}
	for _, v := range patch {
		if i, ok := by[v.ID]; ok {
			dst[i] = v
		} else {
			dst = append(dst, v)
		}
	}
	return dst
}
func mergeRouting(dst, patch []RoutingGroup) []RoutingGroup {
	by := map[string]int{}
	for i, v := range dst {
		by[v.ID] = i
	}
	for _, v := range patch {
		if i, ok := by[v.ID]; ok {
			dst[i] = v
		} else {
			dst = append(dst, v)
		}
	}
	return dst
}

// Export emits the Sahayi-owned composition only and refuses suspicious
// embedded credentials even if a file was hand-edited after it was saved.
func (s *Store) Export() ([]byte, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	c, err := s.load()
	if err != nil {
		return nil, err
	}
	b, err := json.MarshalIndent(c, "", "  ")
	if err != nil {
		return nil, err
	}
	if err := rejectEmbeddedSecrets(b); err != nil {
		return nil, err
	}
	return b, nil
}

var (
	secretToken      = regexp.MustCompile(`(?i)(sk-[a-z0-9_-]{20,}|gh[pousr]_[a-z0-9_]{20,}|xox[baprs]-[a-z0-9-]{20,})`)
	secretAssignment = regexp.MustCompile(`(?i)(?:api[_-]?key|access[_-]?token|password)["']?\s*[:=]\s*["']?([a-z0-9_./+=-]{12,})`)
)

func rejectEmbeddedSecrets(data []byte) error {
	if secretToken.Match(data) {
		return errors.New("modelhub: configuration contains inline credential-like data; replace it with a secret reference")
	}
	for _, match := range secretAssignment.FindAllSubmatch(data, -1) {
		value := strings.ToLower(string(match[1]))
		if strings.HasPrefix(value, "vault://") || strings.HasPrefix(value, "secret://") || strings.HasPrefix(value, "env://") {
			continue
		}
		return errors.New("modelhub: configuration contains inline credential-like data; replace it with a secret reference")
	}
	return nil
}

// DeepLinkInput follows CC Switch's documented ccswitch://v1/import protocol.
type DeepLinkInput struct {
	Resource          string
	App               string
	Name              string
	Endpoint          string
	Model             string
	APIKey            string
	IncludeAPIKey     bool
	Authorized        bool
	Apps              []string
	MCPConfig         json.RawMessage
	PromptContent     string
	PromptDescription string
	SkillRepository   string
	SkillDirectory    string
	SkillBranch       string
}

func BuildCCSwitchLink(in DeepLinkInput) (string, error) {
	resource := strings.ToLower(strings.TrimSpace(in.Resource))
	if resource != "provider" && resource != "mcp" && resource != "prompt" && resource != "skill" {
		return "", errors.New("modelhub: unsupported CC Switch resource")
	}
	if (resource == "provider" || resource == "prompt") && strings.TrimSpace(in.App) == "" {
		return "", errors.New("modelhub: app is required")
	}
	if in.App != "" && (strings.TrimSpace(in.App) != in.App || strings.ContainsAny(in.App, " \t\r\n\\\x00")) {
		return "", errors.New("modelhub: invalid app identifier")
	}
	if in.Name != "" && strings.TrimSpace(in.Name) != in.Name {
		return "", errors.New("modelhub: invalid resource name")
	}
	q := url.Values{}
	q.Set("resource", resource)
	if in.App != "" {
		q.Set("app", in.App)
	}
	if in.Name != "" {
		q.Set("name", in.Name)
	}
	switch resource {
	case "provider":
		if strings.TrimSpace(in.Name) == "" {
			return "", errors.New("modelhub: provider name is required")
		}
		if in.Endpoint == "" || in.APIKey == "" {
			return "", errors.New("modelhub: CC Switch providers require an endpoint and an explicitly authorized API key")
		}
		if err := validateEndpoint(in.Endpoint); err != nil {
			return "", err
		}
		q.Set("endpoint", in.Endpoint)
		if in.Model != "" {
			q.Set("model", in.Model)
		}
		if in.APIKey != "" {
			if !in.Authorized || !in.IncludeAPIKey {
				return "", ErrSecretNotAuthorized
			}
			q.Set("apiKey", in.APIKey)
		}
	case "mcp":
		if len(in.Apps) == 0 || len(in.MCPConfig) == 0 {
			return "", errors.New("modelhub: MCP apps and config are required")
		}
		var mcpRoot struct {
			MCPServers map[string]json.RawMessage `json:"mcpServers"`
		}
		if err := json.Unmarshal(in.MCPConfig, &mcpRoot); err != nil || len(mcpRoot.MCPServers) == 0 {
			return "", errors.New("modelhub: MCP config must contain a non-empty mcpServers object")
		}
		if rejectEmbeddedSecrets(in.MCPConfig) != nil && (!in.Authorized || !in.IncludeAPIKey) {
			return "", ErrSecretNotAuthorized
		}
		for _, app := range in.Apps {
			if !validAtom(app) {
				return "", errors.New("modelhub: invalid MCP app identifier")
			}
		}
		q.Set("apps", strings.Join(in.Apps, ","))
		q.Set("config", base64.StdEncoding.EncodeToString(in.MCPConfig))
	case "prompt":
		if strings.TrimSpace(in.Name) == "" {
			return "", errors.New("modelhub: prompt name is required")
		}
		if in.PromptContent == "" {
			return "", errors.New("modelhub: prompt content is required")
		}
		if rejectEmbeddedSecrets([]byte(in.PromptContent)) != nil && (!in.Authorized || !in.IncludeAPIKey) {
			return "", ErrSecretNotAuthorized
		}
		q.Set("content", base64.StdEncoding.EncodeToString([]byte(in.PromptContent)))
		if in.PromptDescription != "" {
			q.Set("description", in.PromptDescription)
		}
	case "skill":
		if !validSkillRepository(in.SkillRepository) {
			return "", errors.New("modelhub: skill repository must be owner/name")
		}
		if in.SkillDirectory != "" {
			clean := path.Clean(strings.ReplaceAll(in.SkillDirectory, "\\", "/"))
			first, _, _ := strings.Cut(clean, "/")
			if path.IsAbs(clean) || clean == ".." || strings.HasPrefix(clean, "../") || strings.Contains(first, ":") {
				return "", errors.New("modelhub: skill directory must stay inside repository")
			}
			q.Set("directory", clean)
		}
		if in.SkillBranch != "" {
			if strings.ContainsAny(in.SkillBranch, " \t\r\n\\\x00") {
				return "", errors.New("modelhub: invalid skill branch")
			}
			q.Set("branch", in.SkillBranch)
		}
	}
	return "ccswitch://v1/import?" + q.Encode(), nil
}

func validSkillRepository(repo string) bool {
	owner, name, ok := strings.Cut(repo, "/")
	if !ok || owner == "" || name == "" || strings.Contains(name, "/") || strings.ContainsAny(repo, " \t\r\n\\\x00") {
		return false
	}
	return !strings.Contains(owner, "..") && !strings.HasPrefix(owner, ".") && !strings.HasSuffix(owner, ".")
}

// StableProfileIDs returns deterministic profile order for Manager UIs.
func StableProfileIDs(profiles map[string]Profile) []string {
	out := make([]string, 0, len(profiles))
	for id := range profiles {
		out = append(out, id)
	}
	sort.Strings(out)
	return out
}
