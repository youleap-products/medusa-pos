import { migrationPracticeEnabled, practiceLineTotal } from '../migration-practice';

test('standard register rejects variable prices and maintains the three-unit limit', () => {
  expect(migrationPracticeEnabled()).toBe(false);
  expect(practiceLineTotal(1, 14990)).toBe(false);
  expect(practiceLineTotal(2, 200000)).toBe(true);
  expect(practiceLineTotal(4, 400000)).toBe(false);
});
