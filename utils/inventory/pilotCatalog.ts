// Local fixtures only. No Medusa IDs, payment credentials or customer records.
const categories = ['טבעות', 'צמידים', 'שרשראות', 'עגילים', 'תליונים'];
const examples = ['טבעת זהב • מכירת בדיקה', 'צמיד כסף • מידה S', 'צמיד כסף • מידה M', 'שרשרת פנינה'];
export const pilotProducts = Array.from({ length: 1000 }, (_, index) => ({
  id: 'item-' + (index + 1),
  name: examples[index] ?? categories[index % 5] + ' • דגם ' + (index + 1),
  sku: 'DEMO-' + String(index + 1).padStart(4, '0'),
  barcode: String(729000100001 + (index === 2 ? 1 : index)),
  category: ['טבעות', 'צמידים', 'צמידים', 'שרשראות'][index] ?? categories[index % 5],
  unitAgorot: [100000, 14990, 17990, 32000][index] ?? 1000 + (index * 1979) % 87000,
  stock: index === 3 ? 0 : index === 0 ? 12 : 1 + (index % 9),
}));

export const pilotCustomers = Array.from({ length: 100 }, (_, index) => ({
  id: 'customer-' + (index + 1),
  name: ['חברת דמו • שואורום', 'לקוח דמו • מזומן'][index] ?? 'לקוח בדיקה ' + (index + 1),
  credit: index % 3 === 0,
}));
