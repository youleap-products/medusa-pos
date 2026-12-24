import { getProvider } from './registry';
import type { ChargeParams, RefundParams, VoidParams, PaymentResult } from './types';

import { providerKey } from './safety';

// Resolve lazily so a missing terminal does not prevent opening settings.
class PaymentService {
  private active?: ReturnType<typeof getProvider>;
  private get provider() {
    return (this.active ??= getProvider(providerKey(process.env.EXPO_PUBLIC_PAYMENT_PROVIDER, __DEV__)));
  }

  /**
   * Initiates a card-present charge on the terminal.
   * @see {@link PaymentProvider.charge} for full param/return docs
   */
  charge(params: ChargeParams): Promise<PaymentResult> {
    return this.provider.charge(params);
  }

  /**
   * Issues an independent refund on the terminal (cardholder presents card again).
   * @see {@link PaymentProvider.refund} for full param/return docs
   */
  refund(params: RefundParams): Promise<PaymentResult> {
    return this.provider.refund(params);
  }

  /**
   * Voids a transaction before end-of-day Shva transmission.
   * Requires the `uid` from the original charge response.
   * @see {@link PaymentProvider.void} for full param/return docs
   */
  void(params: VoidParams): Promise<PaymentResult> {
    return this.provider.void(params);
  }

  /**
   * Queries a transaction by Xfield — use as a recovery check after a timeout
   * to collect evidence only. A missing result never authorizes a retry.
   * @see {@link PaymentProvider.getStatus} for full param/return docs
   */
  getStatus(xfield: string, expectedAgorot?: number): Promise<PaymentResult> {
    return this.provider.getStatus(xfield, expectedAgorot);
  }
}

export const paymentService = new PaymentService();
