import type { EventAnalysisResult } from '../recognition/event-analyzer.ts';
import type { ProviderTrace } from './contracts.ts';
export function unavailableLocation(uncertainty: string[], providerTrace?: ProviderTrace[]): EventAnalysisResult['location'] {
  return {province: '', city: '', district: '', road: '', nearbyIntersection: '', confidence: 0, provider: 'unavailable',
    uncertainty, ...(providerTrace ? {providerTrace} : {})};
}
export function hasLocation(location: EventAnalysisResult['location']) {
  return location.provider !== 'unavailable' && Boolean(location.road || location.route || location.formattedAddress ||
    location.nearbyIntersection || location.district || location.city || location.locationReferences?.length);
}
