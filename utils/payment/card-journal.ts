import { uuid } from 'expo-modules-core';
import { kv } from '../storage/kv';
import { paymentService } from './PaymentService';
import { attemptGuard } from './attempts';

export const cardJournal = attemptGuard(kv, paymentService, () => uuid.v4().replace(/-/g, '').slice(-19));
