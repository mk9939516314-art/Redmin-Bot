// JS side of the "tcpframe" local transport (see bridge/tcpframe.go): replaces RakNet for the
// localhost hop between the bot and the NetherNet bridge. Frames = [u32 BE length][batch incl. 0xfe].
const net = require('net')
const EventEmitter = require('events')

class TcpFrameClient extends EventEmitter {
  constructor (options = {}) {
    super()
    this.options = options
    this.onConnected = () => {}
    this.onCloseConnection = () => {}
    this.onEncapsulated = () => {}
    this.buf = Buffer.alloc(0)
    this.closed = false
  }

  connect (host = this.options.host, port = this.options.port) {
    this.sock = net.connect({ host, port }, () => { this.sock.setNoDelay(true); this.onConnected() })
    this.sock.on('data', (d) => {
      this.buf = this.buf.length ? Buffer.concat([this.buf, d]) : d
      while (this.buf.length >= 4) {
        const n = this.buf.readUInt32BE(0)
        if (this.buf.length < 4 + n) break
        const frame = this.buf.subarray(4, 4 + n)
        this.buf = this.buf.subarray(4 + n)
        try { this.onEncapsulated({ buffer: Buffer.from(frame) }, 'tcpframe') } catch (e) { console.error('[packet handler error]', e && e.stack ? e.stack.split('\n').slice(0, 6).join(' | ') : e) }
      }
    })
    const end = (reason) => { if (this.closed) return; this.closed = true; this.onCloseConnection(reason || 'tcp closed') }
    this.sock.on('close', () => end('bridge closed connection'))
    this.sock.on('error', (e) => end(e.message))
  }

  sendReliable (buffer) {
    if (!this.sock || this.closed) return
    const hdr = Buffer.alloc(4); hdr.writeUInt32BE(buffer.length, 0)
    this.sock.write(Buffer.concat([hdr, buffer]))
  }

  close () { this.closed = true; try { this.sock?.destroy() } catch (e) {} }

  async ping () { return 'MCPE;Redmin bridge;2225;1.26.60;0;1;0;Redmin;Survival;1;0;0;0;' }
}

module.exports = { TcpFrameClient }
