import type { Language, MembershipStatus } from '../shared';

type Which = 'covered' | 'expiring' | 'expired' | 'all';

/** The printed member list's words in each language (rw and sw: drafts for a native speaker to review). */
export interface MemberListText {
  title: (gym: string) => string;
  which: Record<Which, string>;
  cols: { number: string; name: string; phone: string; plan: string; until: string; status: string; owes: string; visits: string; branch: string; ticks: string };
  status: Record<MembershipStatus, string>;
  members: (n: number) => string;
  printed: (when: string) => string;
  /** Days left after the date: "(12d)". */
  daysLeft: (n: number) => string;
  none: string;
  privacy: string;
  page: (i: number, n: number) => string;
}

export const MEMBER_LIST_TEXT: Record<Language, MemberListText> = {
  en: {
    title: (gym) => `${gym} — member list`,
    which: {
      covered: 'Members covered today (active, expiring soon, frozen, starting soon)',
      expiring: 'Members whose membership ends soon',
      expired: 'Members whose membership has ended',
      all: 'All members',
    },
    cols: { number: 'No.', name: 'Name', phone: 'Phone', plan: 'Plan', until: 'Valid until', status: 'Status', owes: 'Owes', visits: 'Visits', branch: 'Branch', ticks: 'Check-ins' },
    status: { ACTIVE: 'Active', EXPIRING_SOON: 'Expiring soon', UPCOMING: 'Starts soon', SUSPENDED: 'Frozen', EXPIRED: 'Expired', NONE: 'No membership' },
    members: (n) => `${n} member${n === 1 ? '' : 's'}`,
    printed: (when) => `printed ${when}`,
    daysLeft: (n) => `(${n}d)`,
    none: 'No members match.',
    privacy: 'Contains members’ personal data — keep it safe and destroy old copies.',
    page: (i, n) => `Page ${i} of ${n} · GymPin`,
  },
  fr: {
    title: (gym) => `${gym} — liste des membres`,
    which: {
      covered: 'Membres couverts aujourd’hui (actifs, bientôt expirés, gelés, bientôt actifs)',
      expiring: 'Membres dont l’abonnement se termine bientôt',
      expired: 'Membres dont l’abonnement est terminé',
      all: 'Tous les membres',
    },
    cols: { number: 'N°', name: 'Nom', phone: 'Téléphone', plan: 'Formule', until: 'Valable jusqu’au', status: 'Statut', owes: 'Doit', visits: 'Visites', branch: 'Agence', ticks: 'Entrées' },
    status: { ACTIVE: 'Actif', EXPIRING_SOON: 'Bientôt expiré', UPCOMING: 'Bientôt actif', SUSPENDED: 'Gelé', EXPIRED: 'Expiré', NONE: 'Sans abonnement' },
    members: (n) => `${n} membre${n > 1 ? 's' : ''}`,
    printed: (when) => `imprimé le ${when}`,
    daysLeft: (n) => `(${n} j)`,
    none: 'Aucun membre ne correspond.',
    privacy: 'Contient des données personnelles des membres — gardez-la en lieu sûr et détruisez les anciennes copies.',
    page: (i, n) => `Page ${i} sur ${n} · GymPin`,
  },
  rw: {
    title: (gym) => `${gym} — urutonde rw’abanyamuryango`,
    which: {
      covered: 'Abanyamuryango bemerewe uyu munsi (bakora, abenda kurangira, abahagaritswe, abenda gutangira)',
      expiring: 'Abanyamuryango abonema yabo yenda kurangira',
      expired: 'Abanyamuryango abonema yabo yarangiye',
      all: 'Abanyamuryango bose',
    },
    cols: { number: 'No.', name: 'Izina', phone: 'Telefoni', plan: 'Abonema', until: 'Igeza ku wa', status: 'Uko ahagaze', owes: 'Arimo', visits: 'Inshuro', branch: 'Ishami', ticks: 'Kwinjira' },
    status: { ACTIVE: 'Irakora', EXPIRING_SOON: 'Irenda kurangira', UPCOMING: 'Irenda gutangira', SUSPENDED: 'Yahagaritswe', EXPIRED: 'Yarangiye', NONE: 'Nta abonema' },
    members: (n) => `abanyamuryango ${n}`,
    printed: (when) => `byacapwe ${when}`,
    daysLeft: (n) => `(iminsi ${n})`,
    none: 'Nta munyamuryango uhuye n’ibyo washatse.',
    privacy: 'Birimo amakuru bwite y’abanyamuryango — bibike neza kandi wangize kopi za kera.',
    page: (i, n) => `Urupapuro ${i} kuri ${n} · GymPin`,
  },
  sw: {
    title: (gym) => `${gym} — orodha ya wanachama`,
    which: {
      covered: 'Wanachama wanaoruhusiwa leo (hai, wanaokaribia kuisha, waliositishwa, wanaoanza karibuni)',
      expiring: 'Wanachama ambao uanachama wao unaisha karibuni',
      expired: 'Wanachama ambao uanachama wao umeisha',
      all: 'Wanachama wote',
    },
    cols: { number: 'Na.', name: 'Jina', phone: 'Simu', plan: 'Mpango', until: 'Hadi', status: 'Hali', owes: 'Deni', visits: 'Ziara', branch: 'Tawi', ticks: 'Kuingia' },
    status: { ACTIVE: 'Hai', EXPIRING_SOON: 'Inakaribia kuisha', UPCOMING: 'Inaanza karibuni', SUSPENDED: 'Imesitishwa', EXPIRED: 'Imeisha', NONE: 'Hana uanachama' },
    members: (n) => `wanachama ${n}`,
    printed: (when) => `imechapishwa ${when}`,
    daysLeft: (n) => `(siku ${n})`,
    none: 'Hakuna mwanachama anayelingana.',
    privacy: 'Ina data binafsi za wanachama — itunze salama na uharibu nakala za zamani.',
    page: (i, n) => `Ukurasa ${i} wa ${n} · GymPin`,
  },
};
