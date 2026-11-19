import type { Language, PaymentMethod } from '../shared';

/** Staff app notifications in each language (rw and sw: drafts for a native speaker to review). */
export const STAFF_PUSH: Record<Language, { claimTitle: (member: string) => string; claimBody: (amount: string, method: string) => string; methods: Record<PaymentMethod, string> }> = {
  en: {
    claimTitle: (m) => `${m} says they paid`,
    claimBody: (a, by) => `${a} by ${by}. Check and confirm.`,
    methods: { CASH: 'cash', MTN_MOMO: 'MTN Mobile Money', AIRTEL_MONEY: 'Airtel Money', BANK_TRANSFER: 'bank transfer', CARD: 'card', OTHER: 'another method' },
  },
  fr: {
    claimTitle: (m) => `${m} dit avoir payé`,
    claimBody: (a, by) => `${a} par ${by}. Vérifiez et confirmez.`,
    methods: { CASH: 'espèces', MTN_MOMO: 'MTN Mobile Money', AIRTEL_MONEY: 'Airtel Money', BANK_TRANSFER: 'virement bancaire', CARD: 'carte', OTHER: 'un autre moyen' },
  },
  rw: {
    claimTitle: (m) => `${m} avuga ko yishyuye`,
    claimBody: (a, by) => `${a} binyuze kuri ${by}. Genzura wemeze.`,
    methods: { CASH: 'amafaranga mu ntoki', MTN_MOMO: 'MTN Mobile Money', AIRTEL_MONEY: 'Airtel Money', BANK_TRANSFER: 'banki', CARD: 'ikarita', OTHER: 'ubundi buryo' },
  },
  sw: {
    claimTitle: (m) => `${m} anasema amelipa`,
    claimBody: (a, by) => `${a} kwa ${by}. Kagua na uthibitishe.`,
    methods: { CASH: 'pesa taslimu', MTN_MOMO: 'MTN Mobile Money', AIRTEL_MONEY: 'Airtel Money', BANK_TRANSFER: 'uhamisho wa benki', CARD: 'kadi', OTHER: 'njia nyingine' },
  },
};
