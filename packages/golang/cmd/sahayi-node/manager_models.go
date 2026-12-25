package main

import (
	"context"
	"errors"
	"path/filepath"
	"sahayiai/remote/manager"
	"sahayiai/remote/modelhub"
)

type modelManager struct {
	store    *modelhub.Store
	gateway  *modelhub.Gateway
	writable bool
}

func (o *managerOptions) registerModels(cfg *nodeConfig) error {
	if o.allowModelSwitch && o.modelConfig == "" {
		return errors.New("--allow-model-switch 需要 --model-config")
	}
	if o.modelConfig != "" {
		path, err := filepath.Abs(o.modelConfig)
		if err != nil {
			return err
		}
		for _, root := range cfg.Workspaces {
			if rel, e := filepath.Rel(root, path); e == nil && filepath.IsLocal(rel) {
				return errors.New("模型配置不得放入共享工作区")
			}
		}
		store, err := modelhub.OpenStore(path)
		if err != nil {
			return err
		}
		if _, _, err = store.Config(); err != nil {
			return err
		}
		if err = cfg.Managers.register("profiles", "sahayi", &modelManager{store: store, writable: o.allowModelSwitch}); err != nil {
			return err
		}
	}
	if o.magpieURL != "" {
		g, err := modelhub.NewGateway(o.magpieURL, nil)
		if err != nil {
			return err
		}
		return cfg.Managers.register("magpie", "sahayi", &modelManager{gateway: g})
	}
	return nil
}
func (m *modelManager) Capabilities() []string {
	if m.writable && m.store != nil {
		return []string{"model.list", "model.switch"}
	}
	return []string{"model.list"}
}
func (m *modelManager) Execute(ctx context.Context, r manager.Request) manager.Result {
	var result manager.Result
	if r.Action == "model.switch" {
		if !m.writable || m.store == nil || r.Mode == "plan" || ctx.Err() != nil {
			return manager.Result{Error: "permission_denied"}
		}
		if err := m.store.Switch(r.ProfileID, true); err != nil {
			return manager.Result{Error: "profile_switch_failed"}
		}
	} else if r.Action != "model.list" {
		return manager.Result{Error: "unsupported"}
	}
	// Never serialize provider config, prompts, credentials or vault references.
	if m.store != nil {
		profiles, active, err := m.store.Config()
		if err != nil {
			return manager.Result{Error: "profile_unavailable"}
		}
		for _, id := range modelhub.StableProfileIDs(profiles) {
			result.Models = append(result.Models, manager.ModelOption{ID: id, Name: profiles[id].Name, Active: id == active, Kind: "profile"})
		}
	} else {
		if _, err := m.gateway.Discover(ctx); err != nil {
			return manager.Result{Error: "magpie_unavailable"}
		}
		models, err := m.gateway.Models(ctx)
		if err != nil {
			return manager.Result{Error: "catalog_unavailable"}
		}
		for _, item := range models {
			name := item.DisplayName
			if name == "" {
				name = item.ID
			}
			result.Models = append(result.Models, manager.ModelOption{ID: item.ID, Name: name, Kind: "magpie"})
		}
	}
	return result
}
