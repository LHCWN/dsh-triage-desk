/**
 * Triage Desk — what the launcher needs from GitCode (the `ForgeLaunch` shape
 * in `../contract.js`): its links, the hosts its clone remotes name, its
 * built-in prompt texts and tooling note (`./prompts.js`), and the lines a
 * launcher script runs to give the agent the GitCode credential of the
 * machine it runs on (`./launch-credential.js`).
 */

import { parseGitcodeUrl, WEB_HOSTS } from './links.js'
import { gitcodeCredentialCheck, gitcodeLaunchEnvironment } from './launch-credential.js'
import { gitcodePrompt, gitcodeToolingNote } from './prompts.js'
import { parseSlug } from './slug.js'

/** @type {import('../contract.js').ForgeLaunch} */
export const gitcodeLaunch = Object.freeze({
  id: 'gitcode',
  label: 'GitCode',
  // The public web hosts only: a self-hosted GC_HOST's links are not launched (docs/REFERENCE.md).
  parseUrl: (url) => parseGitcodeUrl(url),
  webHosts: WEB_HOSTS,
  parseSlug,
  remoteHosts: Object.freeze({
    // HTTPS remotes and `git@gitcode.com:owner/repo.git` name the web hosts.
    any: WEB_HOSTS,
    ssh: Object.freeze([]),
  }),
  prompt: gitcodePrompt,
  toolingNote: gitcodeToolingNote,
  launchEnvironment: gitcodeLaunchEnvironment,
  credentialCheck: gitcodeCredentialCheck,
})
