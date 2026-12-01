import { create } from "zustand";
import { persist } from "zustand/middleware";
import type { ModelInfo } from "~/types";

interface ModelsState {
	models: ModelInfo[];
	selectedModel: string | null;
	disabledModels: string[];
	setModels: (models: ModelInfo[]) => void;
	selectModel: (name: string) => void;
	toggleEnabled: (name: string) => void;
	isEnabled: (name: string) => boolean;
	availableModels: () => ModelInfo[];
}

export const useModelsStore = create<ModelsState>()(
	persist(
		(set, get) => ({
			models: [],
			selectedModel: null,
			disabledModels: [],
			setModels: (models: ModelInfo[]) => {
				const state = get();
				const usable = models.filter(
					(m) => !state.disabledModels.includes(m.name),
				);
				const stillValid =
					state.selectedModel &&
					usable.some((m) => m.name === state.selectedModel);
				set({
					models,
					selectedModel: stillValid
						? state.selectedModel
						: (usable[0]?.name ?? null),
				});
			},
			selectModel: (name: string) => set({ selectedModel: name }),
			toggleEnabled: (name: string) => {
				const { disabledModels, selectedModel } = get();
				const disabled = disabledModels.includes(name)
					? disabledModels.filter((n) => n !== name)
					: [...disabledModels, name];
				const nextSelected =
					selectedModel === name && disabled.includes(name) ? null : selectedModel;
				set({ disabledModels: disabled, selectedModel: nextSelected });
			},
			isEnabled: (name: string) => !get().disabledModels.includes(name),
			availableModels: () =>
				get().models.filter((m) => !get().disabledModels.includes(m.name)),
		}),
		{
			name: "models-storage",
			partialize: (state) => ({
				selectedModel: state.selectedModel,
				disabledModels: state.disabledModels,
			}),
		},
	),
);
