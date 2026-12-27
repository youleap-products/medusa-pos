const {defineConfig}=require('@medusajs/framework/utils')
module.exports=defineConfig({
 projectConfig:{databaseUrl:'postgresql://poslocal@127.0.0.1:59321/postgres',
  databaseDriverOptions:{connection:{ssl:false}},http:{storeCors:'http://127.0.0.1:19322',adminCors:'http://127.0.0.1:19322',authCors:'http://127.0.0.1:19322'}},
 admin:{disable:true}
})
