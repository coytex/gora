import type { Server } from "node:http"
import type { Socket } from "node:net"
import { Duplex } from "node:stream"
import WebSocket from "ws"

/** A paired byte stream; HTTP parsing, upgrade and ws framing remain real. */
class MemorySocket extends Duplex {
  peer!: MemorySocket
  readonly remoteAddress = "127.0.0.1"
  readonly connecting = false
  setTimeout(): this { return this }
  setNoDelay(): this { return this }
  setKeepAlive(): this { return this }
  _read(): void {}
  _write(chunk: Buffer, _encoding: BufferEncoding, done: (error?: Error | null) => void): void {
    if (this.peer.destroyed) { done(new Error("Memory transport closed")); return }
    this.peer.push(Buffer.from(chunk))
    done()
  }
  _final(done: (error?: Error | null) => void): void { this.peer.push(null); done() }
  _destroy(error: Error | null, done: (error?: Error | null) => void): void {
    if (!this.peer.destroyed) this.peer.destroy()
    done(error)
  }
}

/** Exercise an HTTP server's actual upgrade listener without an OS bind. */
export function connectInMemory(server: Server, url: string): WebSocket {
  const clientSocket = new MemorySocket()
  const serverSocket = new MemorySocket()
  clientSocket.peer = serverSocket; serverSocket.peer = clientSocket
  server.emit("connection", serverSocket)
  return new WebSocket(url, { createConnection: () => clientSocket as unknown as Socket })
}
