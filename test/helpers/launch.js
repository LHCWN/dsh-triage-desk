/**
 * `launchFor(options)`: the host's launch glue (`createLaunch`) over
 * snapshot rows, for prompt and scenario tests. `rows` are `{ section, item }`
 * entries the row lookup answers from; `config` is the saved launcher config;
 * `forges` are the registered forges (production's when absent). Other
 * options go to `createLaunch` as they are.
 */
import { createLaunch } from '../../host/launch.js'
import { FORGE_LAUNCH, normalizeLauncherConfig } from '../../launcher.js'

export function launchFor({ rows = [], config = {}, platform = 'linux', forges = FORGE_LAUNCH, ...rest } = {}) {
  return createLaunch({
    launcherSettings: normalizeLauncherConfig(config, forges),
    platform,
    log: () => {},
    forges,
    findSnapshotEntry: (url, section) => {
      const row = rows.find((entry) => entry.item.url === url && (!section || entry.section === section))
      return row === undefined ? null : { section: row.section, item: row.item }
    },
    ...rest,
  })
}
