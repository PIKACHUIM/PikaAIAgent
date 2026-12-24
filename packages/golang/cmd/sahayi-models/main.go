package main

import (
	"context"
	"encoding/json"
	"errors"
	"flag"
	"fmt"
	"io"
	"os"
	"strings"
	"time"

	"sahayiai/remote/modelhub"
)

func main() {
	if err := run(os.Args[1:], os.Stdout, os.Stderr); err != nil {
		fmt.Fprintln(os.Stderr, err)
		os.Exit(1)
	}
}

func run(args []string, stdout, stderr io.Writer) error {
	if len(args) == 0 {
		return errors.New("usage: sahayi-models gateway|config|ccswitch|magpie")
	}
	switch args[0] {
	case "gateway":
		return runGateway(args[1:], stdout, stderr)
	case "config":
		return runConfig(args[1:], stdout, stderr)
	case "ccswitch":
		return runCCSwitch(args[1:], stdout, stderr)
	case "magpie":
		return runMagpie(args[1:], stdout, stderr)
	default:
		return errors.New("usage: sahayi-models gateway|config|ccswitch|magpie")
	}
}

func commonFlags(name string, args []string, stderr io.Writer) (*flag.FlagSet, *string, *bool, *bool, error) {
	f := flag.NewFlagSet(name, flag.ContinueOnError)
	f.SetOutput(stderr)
	gateway := f.String("gateway", "http://127.0.0.1:3425", "Magpie gateway root URL")
	f.String("session", "", "Magpie session ID")
	f.String("period", "30d", "usage window (today, 7d, 30d, all)")
	yes := f.Bool("yes", false, "confirm a local configuration change")
	jsonOutput := f.Bool("json", true, "emit JSON output")
	if err := f.Parse(args); err != nil {
		return nil, nil, nil, nil, err
	}
	return f, gateway, yes, jsonOutput, nil
}

func newStore(path string) (*modelhub.Store, error) {
	if strings.TrimSpace(path) == "" {
		return nil, errors.New("an explicit --config path is required; this tool does not read Agent configuration")
	}
	return modelhub.OpenStore(path)
}

func emitJSON(w io.Writer, value any) error {
	enc := json.NewEncoder(w)
	enc.SetIndent("", "  ")
	return enc.Encode(value)
}

func runGateway(args []string, stdout, stderr io.Writer) error {
	if len(args) == 0 {
		return errors.New("usage: sahayi-models gateway discover|models|route|usage|quotas")
	}
	f, gatewayURL, _, _, err := commonFlags("gateway", args[1:], stderr)
	if err != nil {
		return err
	}
	gateway, err := modelhub.NewGateway(*gatewayURL, nil)
	if err != nil {
		return err
	}
	ctx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
	defer cancel()
	switch args[0] {
	case "discover":
		value, err := gateway.Discover(ctx)
		if err != nil {
			return err
		}
		return emitJSON(stdout, value)
	case "models":
		kinds := f.Args()
		value, err := gateway.Models(ctx, kinds...)
		if err != nil {
			return err
		}
		return emitJSON(stdout, value)
	case "route":
		session := f.Lookup("session").Value.String()
		if session == "" && len(f.Args()) > 0 {
			session = f.Args()[0]
		}
		if session == "" {
			return errors.New("usage: sahayi-models gateway route <session> [--gateway URL]")
		}
		value, err := gateway.Route(ctx, session)
		if err != nil {
			return err
		}
		return emitJSON(stdout, value)
	case "usage":
		period := f.Lookup("period").Value.String()
		if len(f.Args()) > 0 {
			period = f.Args()[0]
		}
		value, err := gateway.Usage(ctx, period)
		if err != nil {
			return err
		}
		return emitJSON(stdout, value)
	case "quotas":
		value, err := gateway.Quotas(ctx)
		if err != nil {
			return err
		}
		return emitJSON(stdout, value)
	default:
		return errors.New("usage: sahayi-models gateway discover|models|route|usage|quotas")
	}
}

func runConfig(args []string, stdout, stderr io.Writer) error {
	if len(args) == 0 {
		return errors.New("usage: sahayi-models config list|add|switch|backfill|export --config PATH")
	}
	f := flag.NewFlagSet("config", flag.ContinueOnError)
	f.SetOutput(stderr)
	path := f.String("config", "", "Sahayi-owned local model profile file")
	id := f.String("id", "", "profile ID")
	name := f.String("name", "", "profile name")
	provider := f.String("provider", "", "Provider ID")
	endpoint := f.String("endpoint", "", "Provider API endpoint")
	model := f.String("model", "", "model ID")
	confirmed := f.Bool("yes", false, "confirm a local configuration change")
	if err := f.Parse(args[1:]); err != nil {
		return err
	}
	store, err := newStore(*path)
	if err != nil {
		return err
	}
	switch args[0] {
	case "list":
		profiles, active, err := store.Config()
		if err != nil {
			return err
		}
		return emitJSON(stdout, map[string]any{"active_profile": active, "profiles": profiles})
	case "export":
		data, err := store.Export()
		if err != nil {
			return err
		}
		_, err = stdout.Write(append(data, '\n'))
		return err
	case "add":
		if *id == "" || *name == "" {
			return errors.New("config add requires --id and --name")
		}
		profile := modelhub.Profile{ID: *id, Name: *name}
		if *provider != "" || *endpoint != "" || *model != "" {
			if *provider == "" {
				return errors.New("config add requires --provider with --endpoint or --model")
			}
			profile.Providers = []modelhub.ProviderConfig{{ID: *provider, Name: *provider, Endpoint: *endpoint}}
			if *model != "" {
				profile.Providers[0].Models = []string{*model}
			}
		}
		if err := store.UpsertProfile(profile, *confirmed); err != nil {
			return err
		}
		return emitJSON(stdout, map[string]string{"status": "saved", "id": *id})
	case "switch":
		if err := store.Switch(*id, *confirmed); err != nil {
			return err
		}
		return emitJSON(stdout, map[string]string{"status": "active", "id": *id})
	case "backfill":
		if *id == "" || *provider == "" {
			return errors.New("config backfill requires --id and --provider")
		}
		patch := modelhub.Profile{Providers: []modelhub.ProviderConfig{{ID: *provider, Name: *provider, Endpoint: *endpoint}}}
		if *model != "" {
			patch.Providers[0].Models = []string{*model}
		}
		if err := store.Backfill(*id, patch, *confirmed); err != nil {
			return err
		}
		return emitJSON(stdout, map[string]string{"status": "updated", "id": *id})
	default:
		return errors.New("usage: sahayi-models config list|add|switch|backfill|export --config PATH")
	}
}

func runMagpie(args []string, stdout, stderr io.Writer) error {
	if len(args) == 0 {
		return errors.New("usage: sahayi-models magpie providers|groups|provider|group|intent|quota-cap")
	}
	f := flag.NewFlagSet("magpie", flag.ContinueOnError)
	f.SetOutput(stderr)
	binary := f.String("bin", "magpie", "official Magpie CLI executable")
	id := f.String("id", "", "provider or group ID")
	endpoint := f.String("endpoint", "", "HTTP(S) provider endpoint")
	models := f.String("models", "", "comma-separated model IDs")
	fallback := f.String("fallback", "", "comma-separated fallback model IDs")
	routing := f.String("routing", "order", "Magpie routing mode")
	pick := f.String("pick", "", "manually picked model for manual routing")
	stays := f.String("stays", "", "conversation affinity: session")
	group := f.String("group", "", "Magpie group ID")
	intent := f.String("intent", "", "user-approved intent description")
	classifier := f.String("classifier", "", "classifier model ID")
	pin := f.String("pin", "", "public provider/account ID")
	percent := f.Int("percent", -1, "account quota percentage")
	confirmed := f.Bool("yes", false, "confirm the requested Magpie configuration change")
	if err := f.Parse(args[1:]); err != nil {
		return err
	}
	client := modelhub.MagpieCLI{Runner: modelhub.NewCommandRunner(*binary)}
	var out []byte
	var err error
	switch args[0] {
	case "providers":
		out, err = client.Providers(context.Background())
	case "groups":
		out, err = client.Groups(context.Background())
	case "provider":
		out, err = client.AddProvider(context.Background(), modelhub.ProviderSpec{ID: *id, Endpoint: *endpoint, Models: csv(*models), Fallback: csv(*fallback)}, *confirmed)
	case "group":
		out, err = client.SetGroup(context.Background(), modelhub.RoutingGroupSpec{ID: *id, Models: csv(*models), Routing: *routing, Stays: *stays, Pick: *pick}, *confirmed)
	case "intent":
		out, err = client.AddIntentRule(context.Background(), *group, *intent, strings.Join(csv(*models), ","), *classifier, *confirmed)
	case "quota-cap":
		out, err = client.SetAccountCap(context.Background(), *pin, *percent, *confirmed)
	default:
		return errors.New("usage: sahayi-models magpie providers|groups|provider|group|intent|quota-cap")
	}
	if err != nil {
		return err
	}
	_, err = stdout.Write(out)
	if err == nil && len(out) > 0 && out[len(out)-1] != '\n' {
		_, err = fmt.Fprintln(stdout)
	}
	return err
}

func csv(value string) []string {
	var out []string
	for _, item := range strings.Split(value, ",") {
		if item = strings.TrimSpace(item); item != "" {
			out = append(out, item)
		}
	}
	return out
}

func runCCSwitch(args []string, stdout, stderr io.Writer) error {
	if len(args) == 0 || args[0] != "link" {
		return errors.New("usage: sahayi-models ccswitch link --resource provider|mcp|prompt|skill")
	}
	f := flag.NewFlagSet("ccswitch link", flag.ContinueOnError)
	f.SetOutput(stderr)
	resource := f.String("resource", "", "provider, mcp, prompt, or skill")
	app := f.String("app", "", "CC Switch Agent ID")
	name := f.String("name", "", "configuration name")
	endpoint := f.String("endpoint", "", "HTTP(S) provider endpoint")
	model := f.String("model", "", "default model")
	apiKeyStdin := f.Bool("api-key-stdin", false, "read API key from standard input (never from command arguments)")
	includeKey := f.Bool("include-api-key", false, "include API key in output (the link contains a secret; do not share it)")
	authorized := f.Bool("authorize-secret", false, "explicitly authorize carrying API key in the URI")
	apps := f.String("apps", "", "comma-separated CC Switch apps for MCP")
	mcp := f.String("mcp-json", "", "MCP server JSON")
	prompt := f.String("prompt", "", "prompt text")
	promptDesc := f.String("description", "", "prompt description")
	repo := f.String("repo", "", "skill owner/name")
	directory := f.String("directory", "", "skill directory")
	branch := f.String("branch", "", "skill branch")
	if err := f.Parse(args[1:]); err != nil {
		return err
	}
	var apiKey string
	if *apiKeyStdin {
		if !*includeKey || !*authorized {
			return errors.New("reading a key requires --include-api-key and --authorize-secret")
		}
		data, err := io.ReadAll(io.LimitReader(os.Stdin, 1<<20))
		if err != nil {
			return errors.New("could not read API key from standard input")
		}
		apiKey = strings.TrimSpace(string(data))
	}
	input := modelhub.DeepLinkInput{Resource: *resource, App: *app, Name: *name, Endpoint: *endpoint, Model: *model, APIKey: apiKey, IncludeAPIKey: *includeKey, Authorized: *authorized, PromptContent: *prompt, PromptDescription: *promptDesc, SkillRepository: *repo, SkillDirectory: *directory, SkillBranch: *branch}
	if *apps != "" {
		for _, item := range strings.Split(*apps, ",") {
			if strings.TrimSpace(item) != "" {
				input.Apps = append(input.Apps, strings.TrimSpace(item))
			}
		}
	}
	if *mcp != "" {
		input.MCPConfig = []byte(*mcp)
	}
	link, err := modelhub.BuildCCSwitchLink(input)
	if err != nil {
		return err
	}
	_, err = fmt.Fprintln(stdout, link)
	return err
}
