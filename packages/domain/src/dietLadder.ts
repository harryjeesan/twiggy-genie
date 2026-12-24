/**
 * The diet ladder (isDishAllowedForDiet, compareDishDietClass) lives in
 * @twiggy/schemas/primitives.ts as a shared primitive and is re-exported here.
 *
 * `dishDietClassFor` is defined HERE rather than re-exported: the schemas version returns
 * `jain` whenever `jain_friendly` is true, whatever `veg_type` says. A dish flagged
 * jain-friendly but recorded as egg or nonveg is a data error, and it must fail towards
 * the stricter class, never be served to a Jain user. Every guardrail and the seed
 * derivation use this version.
 */
import { VEG_TYPE_VALUES, type DishDietClass, type VegType } from '@twiggy/schemas';

export {
  isDishAllowedForDiet,
  compareDishDietClass,
  DIET_VALUES,
  DISH_DIET_CLASS_VALUES,
  VEG_TYPE_VALUES,
} from '@twiggy/schemas';
export type { Diet, DishDietClass, VegType } from '@twiggy/schemas';

/**
 * A dish's class on the diet ladder. `jain` only when the dish is veg AND jain-friendly.
 * An unrecognised `veg_type` fails closed as `nonveg`.
 */
export function dishDietClassFor(dish: {
  veg_type: VegType;
  jain_friendly: boolean;
}): DishDietClass {
  if (!(VEG_TYPE_VALUES as readonly string[]).includes(dish.veg_type)) return 'nonveg';
  if (dish.veg_type === 'veg' && dish.jain_friendly === true) return 'jain';
  return dish.veg_type;
}
