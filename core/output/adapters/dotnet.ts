// .NET: dotnet restore, build e test (MSBuild e VSTest), em inglês e português.
import type { Adapter, Op, Rule } from '../types'

const MSBUILD: readonly Rule[] = [
  { id: 'restauração', re: /^ +(Determining projects to restore\.\.\.|Determinando os projetos a serem restaurados\.\.\.|All projects are up-to-date for restore\.|Todos os projetos estão atualizados para restauração\.)$/ },
  { id: 'restauração', re: /^ +(Restored .+\.\w+proj \(in [\d.,]+ \w+\)\.|.+\.\w+proj restaurado \(em [\d.,]+ \w+\)\.)$/, named: true },
  { id: 'artefato gerado', re: /^ {2}\S+ -> \S.*\.(dll|exe)$/, named: true },
]
const VSTEST: readonly Rule[] = [
  { id: 'etapa', re: /^(Starting test execution, please wait\.\.\.|Iniciando execução de teste, espere\.\.\.)$/ },
  { id: 'etapa', re: /^(A total of \d+ test files matched the specified pattern\.|\d+ arquivos de teste no total corresponderam ao padrão especificado\.)$/ },
  { id: 'testes aprovados', re: /^ {2}(Passed|Aprovado) .+ \[(< )?[\d.,]+ \w+( [\d.,]+ \w+)?\]$/, named: true },
]

const OPS: Record<string, Op> = { restore: 'install', build: 'build', publish: 'build', pack: 'build', test: 'test' }

export const dotnet: Adapter = {
  id: 'dotnet',
  ecosystem: '.NET',
  commands: ['dotnet'],
  match({ args }) {
    const op = OPS[args[0] ?? '']
    if (!op) return undefined
    // Verbosidade acima da mínima é detalhe pedido de propósito.
    const v = args.findIndex(a => /^(-v|--verbosity)$/.test(a))
    const level = v >= 0 ? args[v + 1] : /^(?:-v|--verbosity|[-/]v)[:=](.+)$/.exec(args.find(a => /^(-v|--verbosity|[-/]v)[:=]/.test(a)) ?? '')?.[1]
    if (level && !/^(q|quiet|m|minimal)$/i.test(level)) return { tool: 'dotnet', op }
    return { tool: 'dotnet', op, rules: op === 'test' ? [...MSBUILD, ...VSTEST] : MSBUILD, dedupe: true }
  },
}
