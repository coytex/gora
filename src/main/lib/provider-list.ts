/**
 * `providers.list`: the rows of Settings → Провайдеры. The connect overview,
 * the OpenAI-compatible connections, the model catalog and the models config
 * are read here and composed by the pure `composeProviderRows`.
 */
import { composeProviderRows, type ProviderRow, type ProviderRowsInput } from "../../shared/provider-rows"

export type ProviderListDeps = {
  overview: () => Promise<ProviderRowsInput["overview"]>
  compatible: () => Promise<ProviderRowsInput["compatible"]>
  catalog: () => Promise<ProviderRowsInput["catalog"]>
  effective: () => Promise<ProviderRowsInput["effective"]>
}

/** Heavy modules (node-pty, the model catalog) load on the first call, not when the router is imported. */
async function defaultDeps(): Promise<ProviderListDeps> {
  const [{ buildProvidersOverview }, models, credentials, config] = await Promise.all([
    import("./trpc/routers/provider-connect"),
    import("./models/config"),
    import("./provider-credentials"),
    import("./openai-compatible/config"),
  ])
  const catalog = async () => { try { return await models.getModelCatalog() } catch { return null } }
  return {
    overview: () => buildProvidersOverview(),
    compatible: async () => ((await credentials.getProviderCredentialService().getSecrets()).openaiCompatible ?? []).map(config.publicOpenAICompatibleProvider),
    catalog,
    effective: async () => models.describeEffective(models.readModelsConfig(), await catalog()),
  }
}

export async function buildProviderList(deps?: ProviderListDeps): Promise<ProviderRow[]> {
  const d = deps ?? await defaultDeps()
  const [overview, compatible, catalog, effective] = await Promise.all([d.overview(), d.compatible(), d.catalog(), d.effective()])
  return composeProviderRows({ overview, compatible, catalog, effective })
}
