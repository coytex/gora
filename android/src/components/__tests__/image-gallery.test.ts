import {collectImages, galleryLayout, imagesOfLine} from '../image-gallery';

const img = (id: string, alt = '') => `![${alt}](gora-asset://${id})`;

describe('imagesOfLine', () => {
  it('reads one or several pictures on a line', () => {
    expect(imagesOfLine(img('a', 'x'))).toEqual([{id: 'a', alt: 'x'}]);
    expect(imagesOfLine(`${img('a')} ${img('b', 'y')}`)).toEqual([{id: 'a', alt: ''}, {id: 'b', alt: 'y'}]);
  });
  it('rejects a line with other text, and plain links', () => {
    expect(imagesOfLine(`see ${img('a')}`)).toBeNull();
    expect(imagesOfLine('[f](gora-asset://a)')).toBeNull();
    expect(imagesOfLine('')).toBeNull();
  });
});

describe('collectImages', () => {
  it('joins adjacent lines and lines separated by blanks, and stops at text', () => {
    const lines = [img('a'), img('b'), '', '', img('c'), 'text', img('d')];
    expect(collectImages(lines, 0)).toEqual({images: [{id: 'a', alt: ''}, {id: 'b', alt: ''}, {id: 'c', alt: ''}], next: 5});
  });
  it('does not swallow trailing blank lines', () => {
    expect(collectImages([img('a'), '', ''], 0).next).toBe(1);
  });
});

describe('galleryLayout', () => {
  it.each([[1, 1, 1, 0], [2, 2, 2, 0], [3, 3, 3, 0], [4, 2, 4, 0], [5, 3, 5, 0], [6, 3, 6, 0], [7, 3, 6, 2], [12, 3, 6, 7]])('%i pictures', (count, cols, shown, more) => {
    expect(galleryLayout(count)).toEqual({cols, shown, more});
  });
});
