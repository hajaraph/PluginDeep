import type { ToolDefinition } from '../types.ts'
import type { Profile } from './agent-context.ts'

const inspectionTools = new Set(['list_files', 'search', 'read_file', 'skill'])

// Une demande mixte (« analyse et corrige ») garde les outils habituels.
export function isProjectOverview(profile: Profile, text: string): boolean {
  if (profile !== 'dsh') return false
  const request = text.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase()
  const structure = /\b(architecture|structures?|arborescence|directory tree|folder layout)\b/.test(request)
  const target = /(?:^|\s)@\S|\b(projet|project|repo|repository|codebase|workspace|dossier|directory|folder)\b/.test(request)
  const question = /\b(analyse[rz]?|analysis|analyze|explique[rz]?|explain|decris|describe|presente|resume|summari[sz]e|overview|comment|how|quel(?:le)?s?|what|details?)\b/.test(request)
  const shortRequest = structure && target && /^(?:(?:le|la|les|the)\s+)?(?:architecture|structures?|arborescence|directory tree|folder (?:structure|layout))\b/.test(request.trimStart())
  if (!shortRequest && !(question && (target || structure))) return false
  const external = /(?:^|\s)[/$]\w|\b(mcp(?:__\w+)?|s[ae]ndbox|bash|shell|powershell|terminal|git|commandes?|commands?|tests?|build|run|run_(?:host_)?command|execute|lance|compile|install\w*)\b/
  const web = /\b(web[_ ]search|internet|en ligne|online|sur le web|recherche web|search the web)\b/
  const editFr = /\b(cree|genere|ecri|redig|enregistr|ajout|modifi|chang|corrig|repar|amelior|optimis|supprim|appliqu|sauvegard|deplac|renomm|remplac|refactori|reorganis)\w*/
  const editEn = /\b(create|generate|write|save|export|add|modify|update|edit|fix|repair|implement|refactor|improve|optimi[sz]e|remove|delete|migrate|apply|move|rename|patch|rewrite|replace)\b/
  const deliverable = /\b(dans (un|le) fichier|fais(-moi| moi)? un (fichier|txt)|to a file|into a file|make a file)\b/
  return ![external, web, editFr, editEn, deliverable].some(pattern => pattern.test(request))
}

// DSH peut envoyer son protocole dans le texte, y compris en plusieurs fragments.
// Seuls les appels structurés de l'API sont exécutables.
export function replyText(profile: Profile, text: string, streaming = false): string | undefined {
  if (profile !== 'dsh') return text
  const marker = '<tool_call>'
  const start = text.trimStart()
  let rest = start
  while (rest.startsWith(marker)) {
    const end = rest.indexOf('</tool_call>')
    if (end < 0) return undefined
    rest = rest.slice(end + '</tool_call>'.length).trimStart()
    if (!rest) return undefined
  }
  if (streaming && rest && marker.startsWith(rest)) return undefined
  return rest === start ? text : rest
}

export function inspectionDefinitions(defs: ToolDefinition[]): ToolDefinition[] {
  return defs.filter(def => inspectionTools.has(def.function.name))
}

export class ToolProgress {
  private recent: string[] = []
  private calls = new Map<string, number>()

  constructor(private readonly profile: Profile) {}

  repeated(name: string, args: string, result: string, failed: boolean): boolean {
    if (this.profile === 'pi') {
      const key = name + '\0' + args
      const hits = (this.calls.get(key) || 0) + 1
      this.calls.set(key, hits)
      if (hits < 3) return false
      this.calls.clear()
      return true
    }
    if (!failed && (name === 'write_file' || name === 'edit_file')) {
      this.recent = []
      return false
    }
    // Des commandes différentes peuvent produire le même inventaire.
    // Pour les sorties courtes, comparer aussi la demande (ex. recherches sans résultat).
    const output = result.replace(/\s+/g, ' ').trim()
    const key = name + '\0' + (!failed && output.length >= 80 ? output : args + '\0' + output)
    this.recent.push(key)
    if (this.recent.length > 12) this.recent.shift()
    return this.recent.filter(previous => previous === key).length >= 3
  }
}
