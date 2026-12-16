import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen } from '@testing-library/react';
import App from './App.jsx';

describe('EduCloud Frontend', () => {
  beforeEach(() => {
    global.fetch = vi.fn(() =>
      Promise.resolve({
        ok: true,
        json: () => Promise.resolve({ courses: [] }),
      })
    );
  });

  it('renders the EduCloud header and authentication form', () => {
    render(<App />);
    expect(screen.getByText('EduCloud')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Register' })).toBeTruthy();
  });
});
