// Registro. Para um ecossistema novo: um arquivo aqui ao lado, uma linha nesta lista e fixtures em ../fixtures.
import type { Adapter } from '../types'
import { ci } from './ci'
import { dotnet } from './dotnet'
import { js } from './js'
import { rust } from './rust'
import { search } from './search'

export const ADAPTERS: readonly Adapter[] = [search, js, dotnet, ci, rust]
