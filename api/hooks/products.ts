import { useMedusaSdk } from '@/contexts/auth';
import { findCatalogVariants, VariantLookup, VariantMatch } from '@/utils/catalog/variant-lookup';
import { AdminProductListParams, AdminProductListResponse } from '@medusajs/types';
import {
  InfiniteData,
  UndefinedInitialDataInfiniteOptions,
  useInfiniteQuery,
  useMutation,
  UseMutationOptions,
  useQuery,
} from '@tanstack/react-query';

const PER_PAGE = 20;

export const useProducts = (
  query?: Omit<AdminProductListParams, 'limit' | 'offset'>,
  limit = PER_PAGE,
  options?: Omit<
    UndefinedInitialDataInfiniteOptions<
      AdminProductListResponse,
      unknown,
      InfiniteData<AdminProductListResponse>,
      readonly unknown[],
      number
    >,
    'queryKey' | 'queryFn' | 'initialPageParam' | 'getNextPageParam' | 'getPreviousPageParam'
  >,
) => {
  const sdk = useMedusaSdk();

  return useInfiniteQuery({
    queryKey: ['products', JSON.stringify(query ?? {})],
    queryFn: async ({ pageParam = 1 }) => {
      return sdk.admin.product.list({
        ...query,
        limit,
        offset: (pageParam - 1) * limit,
      });
    },
    initialPageParam: 1,
    getNextPageParam: (lastPage) => {
      const nextPage = (lastPage.offset + lastPage.limit) / limit + 1;
      return lastPage.count > lastPage.offset + lastPage.limit ? nextPage : undefined;
    },
    getPreviousPageParam: (firstPage) => {
      const prevPage = (firstPage.offset + firstPage.limit) / limit - 1;
      return prevPage >= 1 ? prevPage : undefined;
    },
    ...options,
  });
};

export const useProduct = (productId: string) => {
  const sdk = useMedusaSdk();

  return useQuery({
    queryKey: ['products', 'product', productId],
    queryFn: async () => {
      return sdk.admin.product.retrieve(productId);
    },
    enabled: !!productId,
  });
};

export const useVariantLookup = (
  options?: Omit<UseMutationOptions<VariantMatch[], Error, VariantLookup>, 'mutationKey' | 'mutationFn'>,
) => {
  const sdk = useMedusaSdk();

  return useMutation({
    ...options,
    mutationKey: ['products', 'variant-lookup'],
    mutationFn: (lookup: VariantLookup) =>
      findCatalogVariants(
        lookup,
        (query) => sdk.admin.product.list(query),
        (query) => sdk.admin.productVariant.list(query),
      ),
  });
};
