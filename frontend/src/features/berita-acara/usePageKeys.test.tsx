import { fireEvent, render, screen } from '@testing-library/react';
import { useRef, useState } from 'react';
import { expect, test } from 'vitest';
import { usePageKeys } from './usePageKeys';

function Viewer() {
  const box = useRef<HTMLDivElement>(null);
  const [page, setPage] = useState(1);
  usePageKeys(box, { page, count: 3, setPage });
  return <div><input aria-label="Catatan" /><div ref={box} data-testid="box">Halaman {page}</div></div>;
}

test('arrow keys turn pages while the pointer is over the preview', () => {
  render(<Viewer />);
  const box = screen.getByTestId('box');
  fireEvent.keyDown(window, { key: 'ArrowRight' });
  expect(box).toHaveTextContent('Halaman 1');
  fireEvent.pointerEnter(box);
  fireEvent.keyDown(window, { key: 'ArrowRight' });
  fireEvent.keyDown(window, { key: 'ArrowRight' });
  fireEvent.keyDown(window, { key: 'ArrowRight' });
  expect(box).toHaveTextContent('Halaman 3');
  fireEvent.keyDown(window, { key: 'Home' });
  expect(box).toHaveTextContent('Halaman 1');
});

test('typing in a field does not turn pages', () => {
  render(<Viewer />);
  const box = screen.getByTestId('box');
  fireEvent.pointerEnter(box);
  fireEvent.keyDown(screen.getByLabelText('Catatan'), { key: 'ArrowRight' });
  expect(box).toHaveTextContent('Halaman 1');
});
