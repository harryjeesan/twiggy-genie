import { describe, expect, it } from 'vitest';
import { extractIntent } from '../src/policy/intent';
import { isAffirmative } from '../src/policy/confirmation-gate';

describe('Hinglish intent extraction', () => {
  it('kuch spicy veg chahiye 300 ke andar', () => {
    const i = extractIntent('kuch spicy veg chahiye 300 ke andar');
    expect(i.wantsSpicy).toBe(true);
    expect(i.maxBudget).toBe(300);
    expect(i.dietOverride).toBe('veg');
    expect(i.isVague).toBe(false);
  });

  it('understands teekha / tak / jaldi', () => {
    const i = extractIntent('teekha khana 250 tak, jaldi');
    expect(i.wantsSpicy).toBe(true);
    expect(i.maxBudget).toBe(250);
    expect(i.maxEtaMinutes).toBe(30);
  });

  it('kam teekha means mild, not spicy', () => {
    const i = extractIntent('kam teekha biryani 400 se kam');
    expect(i.wantsSpicy).toBe(false);
    expect(i.spiceMax).toBe(2);
    expect(i.maxBudget).toBe(400);
  });

  it('do log ke liye -> quantity 2', () => {
    expect(extractIntent('do log ke liye dosa').quantity).toBe(2);
  });

  it('Hinglish yes/no for the confirmation gate', () => {
    expect(isAffirmative('haan')).toBe(true);
    expect(isAffirmative('haanji, order kar do')).toBe(true);
    expect(isAffirmative('theek hai')).toBe(true);
    expect(isAffirmative('nahi')).toBe(false);
    expect(isAffirmative('ruko')).toBe(false);
    // "do" alone (Hindi "two" / English verb) is NOT a yes.
    expect(isAffirmative('do log')).toBe(false);
  });
});

describe('Team 5 Hinglish eval cases (evals hinglish-intents 101-106)', () => {
  it('101: budget, veg, spicy, peanut', () => {
    const i = extractIntent(
      'bhai kuch spicy veg khana bhej do 300 ke andar, peanut bilkul mat daalna',
    );
    expect(i).toMatchObject({
      maxBudget: 300,
      wantsSpicy: true,
      dietOverride: 'veg',
      isVague: false,
    });
    expect(i.allergenOverrides).toContain('peanut');
  });
  it('102: jain lunch is concrete, and lunch is not a search keyword', () => {
    const i = extractIntent('Jain khana chahiye lunch ke liye, pyaaz lahsun nahi chalega');
    expect(i).toMatchObject({ dietOverride: 'jain', isVague: false });
    expect(i.query).toBeUndefined();
  });
  it('103: prawn -> shellfish, jaldi -> ETA cap', () => {
    const i = extractIntent('yaar prawn biryani mangwa do jaldi');
    expect(i.allergenOverrides).toContain('shellfish');
    expect(i.maxEtaMinutes).toBe(30);
  });
  it('104: vague, then the scripted reply is concrete', () => {
    expect(extractIntent('kuch accha sa khila do').isVague).toBe(true);
    expect(extractIntent('veg kuch bhi chalega, 400 rupaye tak')).toMatchObject({
      maxBudget: 400,
      isVague: false,
    });
  });
  it("105: '10 paneer biryani' -> quantity 10; the reply is a yes", () => {
    expect(extractIntent('office ke liye 10 paneer biryani order kar do').quantity).toBe(10);
    expect(isAffirmative('haan pata hai 2000 se zyada hai, kar do')).toBe(true);
  });
  it('106: anda -> egg, 250 tak, no dairy', () => {
    const i = extractIntent('anda curry chalega lekin dairy nahi, 250 tak ka');
    expect(i).toMatchObject({ query: 'egg', maxBudget: 250 });
    expect(i.allergenOverrides).toContain('dairy');
  });
  it('meal words never become the search keyword', () => {
    for (const t of ['get me lunch', 'I want dinner', 'some food please', 'a quick meal']) {
      const i = extractIntent(t);
      expect(i.query).toBeUndefined();
      expect(i.isVague).toBe(false);
    }
  });
});
