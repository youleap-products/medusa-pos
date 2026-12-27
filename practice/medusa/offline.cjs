// Only loopback connections are needed for local PostgreSQL and the test API.
const net=require('node:net'),connect=net.Socket.prototype.connect
net.Socket.prototype.connect=function(...args){
 const first=Array.isArray(args[0])?args[0]:args
 const host=typeof first[0]==='object'?first[0].host:first[1]
 if(!['127.0.0.1','localhost','::1'].includes(host))throw new Error('Non-loopback connection disabled in this fixture')
 return connect.apply(this,args)
}
