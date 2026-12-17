import { describe, expect, it } from 'vitest';
import { classify, pointsAtPage } from '../front-door';

describe('the front door', () => {
  it.each([
    ['hi', 'chat'],
    ['Thanks!', 'chat'],
    ['谢谢', 'chat'],
    ['Write a two-line poem about wrens', 'chat'],
    ['Translate "good morning" into French', 'chat'],
    ['What can you do?', 'chat'],
  ])('%s needs no page', (text, route) => {
    expect(classify(text)).toBe(route);
  });

  it.each([
    ['Compare the three cheapest flights to Lisbon next week', 'research'],
    ['What is the latest news on the Mars sample return?', 'research'],
    ['Find out what reviewers say about the Pixel 11', 'research'],
  ])('%s is research', (text, route) => {
    expect(classify(text)).toBe(route);
  });

  it.each([
    ['Click the sign in button', 'action'],
    ['Fill in the form with my details and submit it', 'action'],
    ['Open https://example.com and subscribe', 'action'],
  ])('%s is an action', (text, route) => {
    expect(classify(text)).toBe(route);
  });

  it.each([
    ['Summarize this page', 'page'],
    ['What does the article say about prices?', 'page'],
    ['Explain this table', 'page'],
    ['https://example.com/post/1', 'page'],
    ['', 'page'],
  ])('%s is about the page', (text, route) => {
    expect(classify(text)).toBe(route);
  });

  it('treats a message that carries a selection from the page as about the page', () => {
    expect(classify('Write a summary of it', true)).toBe('page');
    expect(classify('Explain', true)).toBe('page');
    expect(classify('Send it', true)).toBe('action');
  });

  it('says when a research question still points at the page', () => {
    expect(pointsAtPage('Compare this product with its alternatives')).toBe(true);
    expect(pointsAtPage('Compare the best e-bikes under 2000 euros')).toBe(false);
  });
});
