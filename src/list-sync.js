import { state, listChanged } from './state.js'
import { ensureSuggestionData, renderSuggestionHistory } from './suggestions.js'
import {
  ensureRecipes,
  ensureRecipeSuggestions,
  redrawRecipeList,
  renderRecipeSuggestionHistoryList,
} from './recipes.js'

const lists = {
  recipes: {
    loaded: () => state.recipesLoaded,
    rows: () => state.recipes,
    load: () => ensureRecipes(true),
    redraw: redrawRecipeList,
  },
  meal_suggestions: {
    loaded: () => state.suggestionsSectionLoaded,
    rows: () => state.suggestions,
    load: () => ensureSuggestionData(true),
    redraw: renderSuggestionHistory,
  },
  recipe_suggestions: {
    loaded: () => state.recipeSuggestionsLoaded,
    rows: () => state.recipeSuggestions,
    load: () => ensureRecipeSuggestions(true),
    redraw: renderRecipeSuggestionHistoryList,
  },
}

// Reloads, in the background, only the Manage lists that changed on the server.
export function syncChangedLists() {
  if (!state.listVersions || state.view !== 'catalog') return
  for (const [key, list] of Object.entries(lists)) {
    const version = state.listVersions[key]
    // A list that is not loaded yet is fetched fresh by the Manage preload.
    if (!version || !list.loaded()) continue
    delete state.listVersions[key]
    if (listChanged(list.rows(), version)) void reload(key, list)
  }
}

async function reload(key, list) {
  const epoch = state.authEpoch
  try {
    await list.load()
    if (epoch === state.authEpoch && state.view === 'catalog') list.redraw()
  } catch (error) {
    // The next refresh compares again and retries.
    console.error(`Could not refresh ${key}.`, error)
  }
}
