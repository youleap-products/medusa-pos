import { createMedusaReader } from './medusa.mjs';

// In-process Medusa-shaped fixtures. No injected credentials, network or fallback.
export function demoBranch() { return 'demo-store'; }
export function demoReader() {
  return createMedusaReader({
    baseUrl:'https://pos.invalid', token:'synthetic', branchId:demoBranch(),
    salesChannelId:'demo-channel', locationId:'demo-location',
    async fetchImpl(url) {
      if (url.pathname === '/admin/stock-locations/demo-location')
        return Response.json({stock_location:{id:'demo-location',
          sales_channels:[{id:'demo-channel',is_disabled:false}]}});
      const key = /^\/admin\/draft-orders\/(demo-draft-[0-9]{1,12})$/.exec(url.pathname);
      if (!key) return new Response(null,{status:404});
      return Response.json({draft_order:{
        id:key[1],status:'draft',currency_code:'ils',total:1000,customer_id:null,
        sales_channel_id:'demo-channel',items:[{id:'demo-line',quantity:1,unit_price:1000}],
      }});
    },
  });
}
