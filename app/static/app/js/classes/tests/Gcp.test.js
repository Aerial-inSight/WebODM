import Gcp from '../Gcp';

describe('GCP file validation', () => {
  it('rejects a nonnumeric elevation', () => {
    const gcp = new Gcp('EPSG:4326\n-106 35 bad 10 20 image.jpg');
    expect(gcp.valid()).toBe(false);
  });

  it('accepts a numeric elevation with an optional point identifier', () => {
    const gcp = new Gcp('EPSG:4326\n-106 35 1600.5 10 20 image.jpg A');
    expect(gcp.valid()).toBe(true);
  });

  it('rejects non-finite and partially numeric values', () => {
    expect(new Gcp('EPSG:4326\n-106 35 Infinity 10 20 image.jpg').valid()).toBe(false);
    expect(new Gcp('EPSG:4326\n-106 35 5m 10 20 image.jpg').valid()).toBe(false);
  });
});
