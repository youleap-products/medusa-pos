const {Modules,ContainerRegistrationKeys:K} = require('@medusajs/framework/utils')
const flows=require('@medusajs/core-flows')
const fs=require('node:fs'),assert=require('node:assert/strict')
exports.default=async({container:c})=>{
 const query=c.resolve(K.QUERY)
 const userSvc=c.resolve(Modules.USER), auth=c.resolve(Modules.AUTH)
 const email='clerk@example.invalid',password=fs.readFileSync('private-test-pass','utf8').trim()
 const user=await userSvc.createUsers({email,first_name:'Test',last_name:'Clerk'})
 const {authIdentity,error}=await auth.register('emailpass',{body:{email,password}})
 assert.ok(authIdentity && !error)
 await auth.updateAuthIdentities({id:authIdentity.id,app_metadata:{user_id:user.id}})
 const otherEmail='other@example.invalid'
 const other=await userSvc.createUsers({email:otherEmail,first_name:'Second',last_name:'Tester'})
 const identity=await auth.register('emailpass',{body:{email:otherEmail,password}})
 assert.ok(identity.authIdentity&&!identity.error)
 await auth.updateAuthIdentities({id:identity.authIdentity.id,app_metadata:{user_id:other.id}})
 const alternate=await c.resolve(Modules.CUSTOMER).createCustomers({email:'alternate@example.invalid',first_name:'Alternate',last_name:'Tester'})
 const customer=await c.resolve(Modules.CUSTOMER).createCustomers({email:'client@example.invalid',first_name:'Demo',last_name:'Client'})
 const flow=async(name,input)=>(await flows[name](c).run({input})).result
 const [channel]=await flow('createSalesChannelsWorkflow',{salesChannelsData:[{name:'POS synthetic'}]})
 const [region]=await flow('createRegionsWorkflow',{regions:[{name:'Local demo',currency_code:'ils',countries:['il']}]})
 const [location]=await flow('createStockLocationsWorkflow',{locations:[{name:'POS demo stock',address:{country_code:'il',address_1:'Demo 1',city:'Test'}}]})
 await flow('linkSalesChannelsToStockLocationWorkflow',{id:location.id,add:[channel.id]})
 const [profile]=await flow('createShippingProfilesWorkflow',{data:[{name:'POS pickup',type:'default'}]})
 const [product]=await flow('createProductsWorkflow',{products:[{title:'POS synthetic unit',handle:'pos-synthetic-unit',status:'published',shipping_profile_id:profile.id,
  options:[{title:'Size',values:['One']}],sales_channels:[{id:channel.id}],
  variants:[{sku:'POS-SYN-001',barcode:'00123456',title:'One',manage_inventory:true,options:{Size:'One'},prices:[{currency_code:'ils',amount:1000}]}]}]})
 const {data:items}=await query.graph({entity:'inventory_item',fields:['id','sku'],filters:{sku:'POS-SYN-001'}})
 assert.equal(items.length,1)
 await flow('createInventoryLevelsWorkflow',{inventory_levels:[{inventory_item_id:items[0].id,location_id:location.id,stocked_quantity:8}]})
 const ids={other:other.id,alternate:alternate.id,user:user.id,customer:customer.id,channel:channel.id,region:region.id,location:location.id,profile:profile.id,variant:product.variants[0].id,inventory:items[0].id}
 fs.writeFileSync('seed.json',JSON.stringify(ids),{flag:'wx'})
 console.log('PASS synthetic region channel variant inventory 8')
}
