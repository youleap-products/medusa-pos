// Run serially with Medusa 2.25.2 exec on a dedicated, migrated demo database.
// No paid providers, remote assets, live customer imports, or console output of keys.
import { existsSync } from 'node:fs';
import { writeFile } from 'node:fs/promises';
import type { ExecArgs } from '@medusajs/framework/types';
import { ContainerRegistrationKeys, Modules } from '@medusajs/framework/utils';
import {
  createApiKeysWorkflow,
  createRegionsWorkflow,
  createSalesChannelsWorkflow,
  createShippingOptionsWorkflow,
  createShippingProfilesWorkflow,
  createStockLocationsWorkflow,
  createStoresWorkflow,
  createTaxRegionsWorkflow,
  linkSalesChannelsToApiKeyWorkflow,
  linkSalesChannelsToStockLocationWorkflow,
  updateSalesChannelsWorkflow,
  updateStoresWorkflow,
} from '@medusajs/medusa/core-flows';
import { seedCatalog } from './catalog';
import { seedDrafts } from './drafts';

const storeName = 'You POS HYP Demo';
const supported_currencies = [{ currency_code: 'ils', is_default: true }];
const locationSpecs = [
  { branchId: 'north', city: 'Haifa' },
  { branchId: 'central', city: 'Tel Aviv' },
  { branchId: 'south', city: 'Beer Sheva' },
];

function count(value: string | undefined, fallback: number) {
  const n = Number(value ?? fallback);
  if (!Number.isSafeInteger(n) || n < 1 || n > 10000) throw Error('INVALID_DEMO_COUNT');
  return n;
}

export default async function seed({ container }: ExecArgs) {
  if (process.env.POS_DEMO_SEED !== 'yes') throw Error('POS_DEMO_SEED_REQUIRED');
  const productCount = count(process.env.DEMO_PRODUCT_COUNT, 60);
  const customerCount = count(process.env.DEMO_CUSTOMER_COUNT, 100);
  const logger = container.resolve(ContainerRegistrationKeys.LOGGER);
  const link = container.resolve(ContainerRegistrationKeys.LINK);
  const query = container.resolve(ContainerRegistrationKeys.QUERY);
  const fulfillment = container.resolve(Modules.FULFILLMENT);

  // Use stable keys for recovery after an interrupted seed. Never infer a match
  // from a substring, and reject ambiguous records instead of creating a copy.
  async function one(entity: string, filters: Record<string, string>) {
    const { data } = await query.graph({
      entity, fields: ['id'], filters, pagination: { take: 2 },
    });
    if (data.length > 1) throw Error('AMBIGUOUS_DEMO_' + entity);
    return (data[0] as { id: string } | undefined)?.id;
  }

  const stores = await container.resolve(Modules.STORE).listStores();
  if (stores.length > 1) throw Error('DEMO_REQUIRES_SINGLE_STORE');
  const existing = stores[0];
  if (existing?.name !== storeName) {
    // A newly migrated installation may already contain the framework's base store.
    for (const entity of ['product', 'customer', 'order', 'region', 'stock_location']) {
      if (await one(entity, {})) throw Error('DEMO_REQUIRES_EMPTY_DATABASE');
    }
    if (existing && existing.name !== 'Medusa Store') throw Error('UNEXPECTED_EXISTING_STORE');
  }
  const storeId = existing?.id ?? (await createStoresWorkflow(container).run({
    input: { stores: [{ name: storeName, supported_currencies }] },
  })).result[0].id;
  if (existing && existing.name !== storeName) {
    await updateStoresWorkflow(container).run({
      input: { selector: { id: storeId }, update: { name: storeName, supported_currencies } },
    });
  }

  const regionName = storeName + ' IL';
  const regionId = await one('region', { name: regionName }) ?? (await createRegionsWorkflow(container).run({
    input: { regions: [{
      name: regionName, currency_code: 'ils', countries: ['il'], payment_providers: ['pp_system_default'],
    }] },
  })).result[0].id;
  if (!await one('tax_region', { country_code: 'il' })) {
    await createTaxRegionsWorkflow(container).run({ input: [{ country_code: 'il', provider_id: 'tp_system' }] });
  }

  const shippingProfileId = await one('shipping_profile', { type: 'default' }) ??
    (await createShippingProfilesWorkflow(container).run({
      input: { data: [{ name: storeName + ' Shipping', type: 'default' }] },
    })).result[0].id;
  // Medusa's createDefaultsWorkflow can supply a publishable key already linked to its default channel.
  const keyId = await one('api_key', { type: 'publishable' }) ??
    (await createApiKeysWorkflow(container).run({
      input: { api_keys: [{ title: storeName, type: 'publishable', created_by: '' }] },
    })).result[0].id;

  const branches: { branchId: string; locationId: string; salesChannelId: string }[] = [];
  for (const { branchId, city } of locationSpecs) {
    const name = storeName + ' ' + branchId;
    let salesChannelId = await one('sales_channel', { name });
    if (!salesChannelId && branchId === 'north') {
      const defaultId = await one('sales_channel', { name: 'Default Sales Channel' });
      if (defaultId) {
        await updateSalesChannelsWorkflow(container).run({
          input: { selector: { id: defaultId }, update: { name } },
        });
        salesChannelId = defaultId;
      }
    }
    salesChannelId ??= (await createSalesChannelsWorkflow(container).run({
      input: { salesChannelsData: [{ name }] },
    })).result[0].id;
    const locationId = await one('stock_location', { name }) ??
      (await createStockLocationsWorkflow(container).run({
        input: { locations: [{ name, address: { address_1: 'Demo only', city, country_code: 'IL' } }] },
      })).result[0].id;
    const location = { stock_location_id: locationId };
    const channel = { sales_channel_id: salesChannelId };
    const byLocation = await one('sales_channel_location', location);
    const byChannel = await one('sales_channel_location', channel);
    if (byLocation !== byChannel) throw Error('DEMO_BRANCH_LINK_CONFLICT');
    if (!byLocation) {
      await linkSalesChannelsToStockLocationWorkflow(container).run({
        input: { id: locationId, add: [salesChannelId] },
      });
    }
    if (!await one('publishable_api_key_sales_channel', { publishable_key_id: keyId, ...channel })) {
      await linkSalesChannelsToApiKeyWorkflow(container).run({ input: { id: keyId, add: [salesChannelId] } });
    }
    const provider = { fulfillment_provider_id: 'manual_manual' };
    if (!await one('location_fulfillment_provider', { ...location, ...provider })) {
      await link.create({ [Modules.STOCK_LOCATION]: location, [Modules.FULFILLMENT]: provider });
    }

    const sets = await fulfillment.listFulfillmentSets({ name }, { relations: ['service_zones'] });
    if (sets.length > 1) throw Error('AMBIGUOUS_DEMO_FULFILLMENT_SET');
    const set = sets[0] ?? await fulfillment.createFulfillmentSets({
      name, type: 'shipping',
      service_zones: [{ name, geo_zones: [{ country_code: 'il', type: 'country' }] }],
    });
    if (set.service_zones.length !== 1) throw Error('INVALID_DEMO_SERVICE_ZONE');
    const fulfillmentSet = { fulfillment_set_id: set.id };
    if (!await one('location_fulfillment_set', { ...location, ...fulfillmentSet })) {
      await link.create({ [Modules.STOCK_LOCATION]: location, [Modules.FULFILLMENT]: fulfillmentSet });
    }
    const service_zone_id = set.service_zones[0].id;
    if (!await one('shipping_option', { service_zone_id, name })) {
      await createShippingOptionsWorkflow(container).run({
        input: [{
          name, service_zone_id, shipping_profile_id: shippingProfileId, price_type: 'flat',
          provider_id: 'manual_manual',
          type: { label: 'Demo delivery', description: 'Demo only', code: 'demo-' + branchId },
          prices: [{ currency_code: 'ils', amount: 0 }, { region_id: regionId, amount: 0 }],
          rules: [
            { attribute: 'enabled_in_store', value: 'true', operator: 'eq' },
            { attribute: 'is_return', value: 'false', operator: 'eq' },
          ],
        }],
      });
    }
    branches.push({ branchId, salesChannelId, locationId });
  }

  await updateStoresWorkflow(container).run({
    input: { selector: { id: storeId }, update: {
      default_region_id: regionId,
      default_sales_channel_id: branches[0].salesChannelId,
      default_location_id: branches[0].locationId,
    } },
  });
  const catalog = await seedCatalog(container, {
    channelIds: branches.map(b => b.salesChannelId),
    locationIds: branches.map(b => b.locationId),
    shippingProfileId, productCount, customerCount,
  });
  await seedDrafts(container, { regionId, branches, ringSku: catalog.ringSku });
  const keyPath = '../.pos-admin';
  if (!existsSync(keyPath)) {
    const title = 'POS demo server';
    if (await one('api_key', { type: 'secret', title })) throw Error('DEMO_KEY_MISSING_ON_DISK');
    const key = await container.resolve(Modules.API_KEY).createApiKeys({ title, type: 'secret', created_by: '' });
    if (!/^sk_[a-f0-9]{64}$/.test(key.token)) throw Error('DEMO_KEY_NOT_GENERATED');
    await writeFile(keyPath, key.token, { flag: 'wx', mode: 0o600 });
  }
  logger.info('POS demo ready: 3 branches, ILS, manual payment and shipping.');
}
