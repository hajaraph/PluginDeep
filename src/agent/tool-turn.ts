import type { ToolDefinition } from '../types.ts'
import type { Profile } from './agent-context.ts'

const inspectionTools = new Set(['list_files', 'search', 'read_file', 'skill'])

// Une demande mixte (« analyse et corrige ») garde les outils habituels.
export function isProjectOverview(profile: Profile, text: string): boolean {
  if (profile !== 'dsh') return false
  const request = text.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase()
  if (!/\b(projet|project|repo|repository|codebase|architecture|structure|arborescence|workspace)\b/.test(request)) return false
  if (!/\b(analyse[rz]?|analysis|analyze|explique[rz]?|explain|decris|describe|presente|resume|summari[sz]e|overview|comment|how|quel(?:le)?s?|what)\b/.test(request)) return false
  const external = /(?:^|\s)[/$]\w|\b(mcp|shell|powershell|terminal|git|commandes?|commands?|tests?|build|run|execute|lance|compile|install\w*)\b/
  const editFr = /\b(cree|genere|ecri|redig|enregistr|ajout|modifi|chang|corrig|repar|amelior|optimis|supprim|appliqu|sauvegard|deplac|renomm|remplac|refactori|reorganis)\w*/
  const editEn = /\b(create|generate|write|save|export|add|modify|update|edit|fix|repair|implement|refactor|improve|optimi[sz]e|remove|delete|migrate|apply|move|rename|patch|rewrite|replace)\b/
  const deliverable = /\b(dans (un|le) fichier|fais(-moi| moi)? un (fichier|txt)|to a file|into a file|make a file)\b/
  return ![external, editFr, editEn, deliverable].some(pattern => pattern.test(request))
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
