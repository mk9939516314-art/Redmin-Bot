// bedrock-protocol 3.59 loads 'raknet-native' eagerly, which needs a C++ build that fails on
// phones (Termux) and many hosts. If it can't load, alias it to the prebuilt 'raknet-node'
// or a harmless stub — the real connection then uses RAKNET_BACKEND (raknet-node / jsp-raknet).
const Module = require('module')
function canLoad (name) { try { require(name); return true } catch (e) { return false } }
if (!canLoad('raknet-native')) {
  let path
  try { path = require.resolve('raknet-native') } catch (e) { path = null }
  let impl
  if (require('./raknet-select').nativeNodeOk() && canLoad('raknet-node')) impl = require('raknet-node')
  else {
    class Unavailable { constructor () { throw new Error('raknet-native unavailable; use RAKNET_BACKEND=jsp-raknet') } }
    impl = { Client: Unavailable, Server: Unavailable, PacketPriority: {}, PacketReliability: {} }
  }
  const origResolve = Module._resolveFilename
  const fake = path || '/__raknet_native_stub__.js'
  Module._resolveFilename = function (request, ...rest) {
    if (request === 'raknet-native') return fake
    return origResolve.call(this, request, ...rest)
  }
  const m = new Module(fake); m.filename = fake; m.loaded = true; m.exports = impl
  require.cache[fake] = m
}
