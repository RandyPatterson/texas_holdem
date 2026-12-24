import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { OpenTablesList } from '../src/client/PublicOpenTables';

describe('public open tables', () => {
  it('shows table details and labelled player and observer links', () => {
    const markup = renderToStaticMarkup(createElement(OpenTablesList, {
      tables: [{
        createdAt: '2026-02-01T00:00:00.000Z',
        occupiedSeats: 2,
        maxSeats: 9,
        connectedPlayers: 1,
        playerPath: '/t/1234',
        observerPath: '/observe/1234',
      }],
    }));
    expect(markup).toContain('dateTime="2026-02-01T00:00:00.000Z"');
    expect(markup).toContain('2 / 9');
    expect(markup).toContain('<td>1</td>');
    expect(markup).toContain('href="/t/1234"');
    expect(markup).toContain('href="/observe/1234"');
    expect(markup).toContain('aria-label="Connect as a player"');
    expect(markup).toContain('aria-label="Connect as an observer"');
    expect(markup.match(/role="tooltip"/g)).toHaveLength(2);
    expect(markup.match(/<svg/g)).toHaveLength(2);
  });

  it('shows an empty state when no tables are open', () => {
    expect(renderToStaticMarkup(createElement(OpenTablesList, { tables: [] }))).toContain('No open tables right now.');
  });
});
