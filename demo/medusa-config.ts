import { defineConfig, loadEnv } from '@medusajs/framework/utils'
loadEnv(process.env.NODE_ENV || 'development',process.cwd())
const db = new URL(process.env.DATABASE_URL || 'about:blank')
if (db.hostname !== '127.0.0.1' || db.protocol !== 'postgres:' || db.pathname !== '/posdemo' ||
    db.username !== 'posdemo' || db.search || db.hash || !db.password ||
    !process.env.JWT_SECRET || !process.env.COOKIE_SECRET) throw Error('LOCAL_DEMO_DB_ONLY')
const local = 'http://127.0.0.1:9000,http://localhost:9000'
module.exports = defineConfig({
  admin:{disable:true},
  projectConfig:{
    databaseUrl:db.href,
    databaseDriverOptions:{connection:{ssl:false}},
    http:{adminCors:local,storeCors:local,authCors:local,
      jwtSecret:process.env.JWT_SECRET,cookieSecret:process.env.COOKIE_SECRET},
  },
})
