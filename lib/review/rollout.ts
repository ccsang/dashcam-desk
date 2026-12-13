export const reviewFeatureLabels = {
  navigation: '快速忽略与切案',
  plate: '按需补读车牌',
  catalog: '合并行为与材料入口',
  backgroundExport: '后台导出成品',
};
export type ReviewFeature = keyof typeof reviewFeatureLabels;
export type ReviewFeatures = Record<ReviewFeature, boolean>;
export const classicReview: ReviewFeatures = {
  navigation: false,
  plate: false,
  catalog: false,
  backgroundExport: false,
};
export const pilotReview: ReviewFeatures = {
  navigation: true,
  plate: true,
  catalog: true,
  backgroundExport: true,
};
export function readReviewFeatures(
  value: unknown,
  defaults = classicReview,
): ReviewFeatures {
  const features = { ...defaults };
  if (typeof value === 'object' && value !== null) {
    for (const key of Object.keys(features) as ReviewFeature[]) {
      const enabled = (value as Partial<ReviewFeatures>)[key];
      if (typeof enabled === 'boolean') features[key] = enabled;
    }
  }
  return features;
}

export const reviewFeatureBits = (features: ReviewFeatures) =>
  Number(features.navigation) +
  2 * Number(features.plate) +
  4 * Number(features.catalog) +
  8 * Number(features.backgroundExport);
