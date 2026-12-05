// raknet-node only ships x64 Linux/Windows binaries and calls process.exit() anywhere else
// (Android/Termux, ARM). So only touch it on those platforms; otherwise use pure-JS jsp-raknet.
module.exports.nativeNodeOk = () =>
  (process.platform === 'linux' || process.platform === 'win32') && process.arch === 'x64'
module.exports.pick = () => {
  if (module.exports.nativeNodeOk()) { try { require('raknet-node'); return 'raknet-node' } catch (e) {} }
  return 'jsp-raknet'
}
