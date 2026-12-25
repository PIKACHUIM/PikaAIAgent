package main

import (
	"bytes"
	"context"
	"crypto/rand"
	"crypto/sha256"
	"encoding/base64"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"strings"
	"time"
)

// APIClient is the ordinary account/cloud API. Its token stays in memory;
// remote E2EE manager calls use the separate manager package.
type APIClient struct {
	baseURL string
	token   string
	http    *http.Client
}

type User struct {
	ID       string `json:"id"`
	Email    string `json:"email"`
	Username string `json:"username"`
	Role     string `json:"role"`
	Status   string `json:"status"`
}

type TokenResponse struct {
	AccessToken  string `json:"access_token"`
	RefreshToken string `json:"refresh_token"`
	TokenType    string `json:"token_type"`
	ExpiresIn    int    `json:"expires_in"`
	User         User   `json:"user"`
}

type Model struct {
	ID                    string    `json:"id"`
	Name                  string    `json:"name"`
	DisplayName           string    `json:"display_name"`
	Capabilities          ModelCaps `json:"capabilities"`
	RateMultiplier        float64   `json:"rate_multiplier"`
	InputPricePerMTokens  int64     `json:"input_price_per_m_tokens_micros"`
	OutputPricePerMTokens int64     `json:"output_price_per_m_tokens_micros"`
	PerRequestPrice       int64     `json:"per_request_price_micros"`
}

type ModelCaps struct {
	Chat bool `json:"chat"`
}

type Device struct {
	ID         string `json:"id"`
	Name       string `json:"name"`
	Platform   string `json:"platform"`
	Presence   string `json:"presence"`
	LastSeenAt string `json:"last_seen_at"`
}

type CostLimit struct {
	Scope           string `json:"scope"`
	RemainingMicros *int64 `json:"remaining_micros"`
}

type CostPreview struct {
	Model           string      `json:"model"`
	Provider        string      `json:"provider"`
	InputTokens     int         `json:"input_tokens"`
	OutputTokens    int         `json:"output_tokens"`
	MinMicros       int64       `json:"min_micros"`
	MaxMicros       int64       `json:"max_micros"`
	RemainingMicros *int64      `json:"remaining_micros"`
	Decision        string      `json:"decision"`
	Reason          *string     `json:"reason"`
	Limits          []CostLimit `json:"limits"`
}

type ChatMessage struct {
	Role    string `json:"role"`
	Content string `json:"content"`
}

type chatCompletionResponse struct {
	Choices []struct {
		Message ChatMessage `json:"message"`
	} `json:"choices"`
}

type OIDCProvider struct {
	ID     string `json:"id"`
	Name   string `json:"name"`
	Issuer string `json:"issuer"`
}

type OIDCConfig struct {
	Enabled   bool           `json:"enabled"`
	Providers []OIDCProvider `json:"providers"`
}

type Pairing struct {
	Code      string `json:"code"`
	ExpiresAt string `json:"expires_at"`
}

func NewAPIClient(server, token string) (*APIClient, error) {
	parsed, err := url.Parse(strings.TrimSpace(server))
	if err != nil || parsed.Host == "" || parsed.User != nil || parsed.RawQuery != "" || parsed.Fragment != "" {
		return nil, errors.New("请输入有效的服务器地址")
	}
	parsed.Scheme = strings.ToLower(parsed.Scheme)
	if parsed.Scheme != "https" && parsed.Scheme != "http" {
		return nil, errors.New("服务器地址必须使用 HTTPS")
	}
	if parsed.Scheme == "http" && !isLoopbackHost(parsed.Hostname()) {
		return nil, errors.New("非本机服务器必须使用 HTTPS")
	}
	parsed.Path = strings.TrimRight(parsed.Path, "/")
	return &APIClient{
		baseURL: strings.TrimRight(parsed.String(), "/"),
		token:   token,
		http: &http.Client{
			Timeout: 45 * time.Second,
			CheckRedirect: func(*http.Request, []*http.Request) error {
				return http.ErrUseLastResponse
			},
		},
	}, nil
}

func isLoopbackHost(host string) bool {
	host = strings.ToLower(host)
	return host == "localhost" || host == "127.0.0.1" || host == "::1"
}

func (c *APIClient) endpoint(path string) (string, error) {
	if c == nil || c.baseURL == "" || !strings.HasPrefix(path, "/") || strings.HasPrefix(path, "//") {
		return "", errors.New("invalid_api_endpoint")
	}
	base, err := url.Parse(c.baseURL)
	if err != nil {
		return "", err
	}
	rel, err := url.Parse(path)
	if err != nil || rel.Host != "" || rel.Fragment != "" || strings.HasPrefix(rel.Path, "//") {
		return "", errors.New("invalid_api_endpoint")
	}
	base.RawPath = strings.TrimRight(base.EscapedPath(), "/") + rel.EscapedPath()
	base.Path = strings.TrimRight(base.Path, "/") + rel.Path
	base.RawQuery = rel.RawQuery
	return base.String(), nil
}

func (c *APIClient) request(ctx context.Context, method, path string, body any, authenticated bool, dst any) error {
	endpoint, err := c.endpoint(path)
	if err != nil {
		return err
	}
	var input io.Reader
	if body != nil {
		encoded, err := json.Marshal(body)
		if err != nil {
			return err
		}
		input = bytes.NewReader(encoded)
	}
	req, err := http.NewRequestWithContext(ctx, method, endpoint, input)
	if err != nil {
		return err
	}
	req.Header.Set("Accept", "application/json")
	if body != nil {
		req.Header.Set("Content-Type", "application/json")
	}
	if authenticated {
		if strings.TrimSpace(c.token) == "" {
			return errors.New("请先登录")
		}
		req.Header.Set("Authorization", "Bearer "+c.token)
	}
	resp, err := c.http.Do(req)
	if err != nil {
		return err
	}
	defer resp.Body.Close()
	if resp.StatusCode < 200 || resp.StatusCode >= 300 {
		return responseError(resp)
	}
	if dst == nil || resp.StatusCode == http.StatusNoContent {
		return nil
	}
	decoder := json.NewDecoder(io.LimitReader(resp.Body, 2<<20))
	if err := decoder.Decode(dst); err != nil {
		return fmt.Errorf("读取服务器响应失败: %w", err)
	}
	return nil
}

type APIResponseError struct {
	StatusCode int
	Message    string
}

func (e APIResponseError) Error() string {
	return fmt.Sprintf("服务器返回 %d：%s", e.StatusCode, e.Message)
}

func costPreviewUnsupported(err error) bool {
	var response APIResponseError
	return errors.As(err, &response) && (response.StatusCode == http.StatusNotFound || response.StatusCode == http.StatusMethodNotAllowed || response.StatusCode == http.StatusNotImplemented)
}

func responseError(resp *http.Response) error {
	data, _ := io.ReadAll(io.LimitReader(resp.Body, 32<<10))
	message := strings.TrimSpace(string(data))
	var payload struct {
		Error json.RawMessage `json:"error"`
	}
	if json.Unmarshal(data, &payload) == nil && len(payload.Error) > 0 {
		var nested struct {
			Message string `json:"message"`
			Code    string `json:"code"`
		}
		if json.Unmarshal(payload.Error, &nested) == nil {
			if nested.Message != "" {
				message = nested.Message
			} else if nested.Code != "" {
				message = nested.Code
			}
		} else {
			var text string
			if json.Unmarshal(payload.Error, &text) == nil && text != "" {
				message = text
			}
		}
	}
	if len(message) > 240 {
		message = message[:240] + "…"
	}
	if message == "" {
		message = http.StatusText(resp.StatusCode)
	}
	return APIResponseError{StatusCode: resp.StatusCode, Message: message}
}

func (c *APIClient) SignIn(ctx context.Context, email, password string) (TokenResponse, error) {
	var result TokenResponse
	err := c.request(ctx, http.MethodPost, "/api/auth/signin", map[string]string{
		"email": email, "password": password,
	}, false, &result)
	if err != nil {
		return TokenResponse{}, err
	}
	if strings.TrimSpace(result.AccessToken) == "" {
		return TokenResponse{}, errors.New("登录响应缺少访问令牌")
	}
	return result, nil
}

func (c *APIClient) WithToken(token string) *APIClient {
	copy := *c
	copy.token = token
	return &copy
}

func (c *APIClient) Me(ctx context.Context) (User, error) {
	var result struct {
		User User `json:"user"`
	}
	err := c.request(ctx, http.MethodGet, "/api/user/me", nil, true, &result)
	return result.User, err
}

func (c *APIClient) Models(ctx context.Context) ([]Model, error) {
	var result struct {
		Models []Model `json:"models"`
	}
	err := c.request(ctx, http.MethodGet, "/api/user/models", nil, true, &result)
	return result.Models, err
}

func (c *APIClient) Devices(ctx context.Context) ([]Device, error) {
	var result struct {
		Devices []Device `json:"devices"`
	}
	err := c.request(ctx, http.MethodGet, "/api/remote/v1/devices", nil, true, &result)
	return result.Devices, err
}

func (c *APIClient) Cost(ctx context.Context, model, message string, maxOutput int) (CostPreview, error) {
	var result CostPreview
	err := c.request(ctx, http.MethodPost, "/api/user/cost-preview", map[string]any{
		"model": model, "message": message, "max_output_tokens": maxOutput,
	}, true, &result)
	if err == nil && result.Decision != "allow" && result.Decision != "reject" {
		return CostPreview{}, errors.New("成本预览返回了未知决策，已阻止发送")
	}
	return result, err
}

func (c *APIClient) Chat(ctx context.Context, model string, messages []ChatMessage, maxTokens int) (string, error) {
	var result chatCompletionResponse
	err := c.request(ctx, http.MethodPost, "/v1/chat/completions", map[string]any{
		"model": model, "messages": messages, "max_tokens": maxTokens,
	}, true, &result)
	if err != nil {
		return "", err
	}
	if len(result.Choices) == 0 {
		return "", errors.New("模型响应没有 choices 内容")
	}
	return result.Choices[0].Message.Content, nil
}

func (c *APIClient) CreatePairing(ctx context.Context) (Pairing, error) {
	var result Pairing
	err := c.request(ctx, http.MethodPost, "/api/remote/v1/pairings", nil, true, &result)
	return result, err
}

func (c *APIClient) OIDC(ctx context.Context) (OIDCConfig, error) {
	var result OIDCConfig
	err := c.request(ctx, http.MethodGet, "/api/auth/oidc/config", nil, false, &result)
	return result, err
}

func (c *APIClient) OIDCStartURL(provider, challenge string) (string, error) {
	endpoint, err := c.endpoint("/api/auth/oidc/start")
	if err != nil {
		return "", err
	}
	parsed, err := url.Parse(endpoint)
	if err != nil {
		return "", err
	}
	query := parsed.Query()
	query.Set("provider", provider)
	query.Set("code_challenge", challenge)
	parsed.RawQuery = query.Encode()
	return parsed.String(), nil
}

func (c *APIClient) ExchangeOIDC(ctx context.Context, code, verifier string) (TokenResponse, error) {
	var result TokenResponse
	err := c.request(ctx, http.MethodPost, "/api/auth/oidc/exchange", map[string]string{
		"code": code, "code_verifier": verifier,
	}, false, &result)
	if err != nil {
		return TokenResponse{}, err
	}
	if strings.TrimSpace(result.AccessToken) == "" {
		return TokenResponse{}, errors.New("单点登录响应缺少访问令牌")
	}
	return result, nil
}

func NewPKCE() (verifier, challenge string, err error) {
	var random [32]byte
	if _, err = rand.Read(random[:]); err != nil {
		return "", "", err
	}
	verifier = base64.RawURLEncoding.EncodeToString(random[:])
	hash := sha256.Sum256([]byte(verifier))
	challenge = base64.RawURLEncoding.EncodeToString(hash[:])
	return verifier, challenge, nil
}
