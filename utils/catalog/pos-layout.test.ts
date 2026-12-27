import { posLayout } from './pos-layout';

describe('POS responsive layout', () => {
  it('keeps a two-column catalog and bottom navigation on a handheld', () => {
    expect(posLayout(390, 844)).toMatchObject({ split: false, columns: 2, railWidth: 0, cartWidth: 0 });
  });

  it('keeps the cart separate on a narrow tablet', () => {
    expect(posLayout(768, 1024)).toMatchObject({ split: false, columns: 4 });
    expect(posLayout(1024, 768)).toMatchObject({ split: false, columns: 5 });
  });

  it('reserves space for the cart and right rail on a wide display', () => {
    expect(posLayout(1100, 720)).toMatchObject({ split: true, railWidth: 112, cartWidth: 360, columns: 3 });
    expect(posLayout(1440, 900)).toMatchObject({ split: true, cartWidth: 420, columns: 4 });
  });

  it('does not squeeze a cart beside the catalog on a short landscape screen', () => {
    expect(posLayout(1280, 599).split).toBe(false);
    expect(posLayout(1100, 600).split).toBe(true);
    expect(posLayout(1099, 900).split).toBe(false);
  });
});
