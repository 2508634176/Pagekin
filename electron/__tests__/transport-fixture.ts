import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http'
import { connect, type AddressInfo, type Socket } from 'node:net'

import { globalDispatcher, type Dispatcher } from '../global-dispatcher'

type ConnectorOptions = { hostname: string; port: string }
interface AgentOptions {
  headersTimeout?: number
  bodyTimeout?: number
  connect?: (options: ConnectorOptions, done: (error: Error | null, socket: Socket | null) => void) => void
}
export type Agent = Dispatcher & { destroy(): Promise<void> }

const servers: Server[] = []
const Agent = globalDispatcher().constructor as new (options: AgentOptions) => Agent

export const agent = (options: AgentOptions): Agent => new Agent(options)

export function agentReaching(port: number, routed: string[]): Agent {
  return agent({
    connect: (options, done) => {
      routed.push(options.hostname)
      const socket = connect(port, '127.0.0.1')
      socket.once('connect', () => done(null, socket))
      socket.once('error', error => done(error, null))
    },
  })
}

export async function listen(handler: (req: IncomingMessage, res: ServerResponse) => void): Promise<number> {
  const server = createServer(handler)
  servers.push(server)
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve))
  return (server.address() as AddressInfo).port
}

export async function closeServers(): Promise<void> {
  await Promise.all(servers.splice(0).map(server => new Promise<void>(resolve => {
    server.closeAllConnections()
    server.close(() => resolve())
  })))
}
