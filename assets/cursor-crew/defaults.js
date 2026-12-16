/*
 * Cursor Crew settings: defaults, limits, the crew roster and normalization.
 * Loaded by the popup, the service worker and the page script; also loads in Node for tests.
 */
(function (root) {
  'use strict';

  const SCOPES = Object.freeze(['viewport', 'scroll']);
  const TEXT_MODES = Object.freeze(['type', 'drag']);
  const AFTER_MODES = Object.freeze(['stay', 'drift', 'fade']);

  const LIMITS = Object.freeze({ crewMin: 1, crewMax: 12, paceMin: 0.5, paceMax: 3.5, paceStep: 0.25 });

  const DEFAULTS = Object.freeze({
    scope: 'viewport',
    text: 'type',
    crewSize: 6,
    pace: 1,
    after: 'stay',
    names: true,
    guides: true,
    crosshair: true,
  });

  const CREW = Object.freeze([
    { name: 'Maya', color: '#2F6BFF', ink: '#FFFFFF' },
    { name: 'Leo', color: '#E5484D', ink: '#FFFFFF' },
    { name: 'Zara', color: '#12A594', ink: '#FFFFFF' },
    { name: 'Kai', color: '#F5A524', ink: '#1B1B1F' },
    { name: 'Nora', color: '#D6409F', ink: '#FFFFFF' },
    { name: 'Omar', color: '#3E9B4F', ink: '#FFFFFF' },
    { name: 'Ines', color: '#FF6B3D', ink: '#FFFFFF' },
    { name: 'Theo', color: '#0EA5E9', ink: '#08131A' },
    { name: 'Lena', color: '#A16207', ink: '#FFFFFF' },
    { name: 'Ravi', color: '#64748B', ink: '#FFFFFF' },
    { name: 'Sana', color: '#84CC16', ink: '#1B1B1F' },
    { name: 'Jon', color: '#1F2937', ink: '#FFFFFF' },
  ].map(Object.freeze));

  const STORAGE_KEY = 'cursorCrewSettings';

  /** Any input (stored, from the form, or missing) becomes a complete, valid settings object. */
  function normalize(input) {
    const src = input && typeof input === 'object' ? input : {};
    const pick = (key, allowed) => (allowed.includes(src[key]) ? src[key] : DEFAULTS[key]);
    const num = (key, lo, hi) =>
      typeof src[key] === 'number' && Number.isFinite(src[key]) ? Math.min(hi, Math.max(lo, src[key])) : DEFAULTS[key];
    const bool = key => (typeof src[key] === 'boolean' ? src[key] : DEFAULTS[key]);
    return {
      scope: pick('scope', SCOPES),
      text: pick('text', TEXT_MODES),
      after: pick('after', AFTER_MODES),
      crewSize: Math.round(num('crewSize', LIMITS.crewMin, LIMITS.crewMax)),
      pace: num('pace', LIMITS.paceMin, LIMITS.paceMax),
      names: bool('names'),
      guides: bool('guides'),
      crosshair: bool('crosshair'),
    };
  }

  const api = Object.freeze({ SCOPES, TEXT_MODES, AFTER_MODES, LIMITS, DEFAULTS, CREW, STORAGE_KEY, normalize });
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else root.CursorCrewConfig = api;
})(typeof globalThis !== 'undefined' ? globalThis : this);
