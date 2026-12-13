'use client';
import * as React from 'react';
import { MapPin, Crosshair } from 'lucide-react';
import { Button } from './ui/button';
import { Input } from './ui/input';
import { NativeSelect } from './ui/native-select';
import {
  formatLocationReference,
  type LocationReference,
} from '../lib/recognition/location-fields';
import type { GpsReview } from '../lib/review/gps';
import { compactReportReference } from '../lib/review/report-location';
import { LocationSearch } from './location-search';
export function LocationReferencePicker({
  choices = [],
  gps,
  onReference,
  onCoordinates,
  mode,
  road,
  showSearch = true,
}: {
  mode?: 'references' | 'coordinates';
  road?: string;
  showSearch?: boolean;
  choices?: LocationReference[];
  gps: GpsReview;
  onReference: (text: string) => void;
  onCoordinates: (gps: GpsReview) => void;
}) {
  const [latitude, setLatitude] = React.useState(gps.latitude),
    [longitude, setLongitude] = React.useState(gps.longitude),
    [system, setSystem] = React.useState(gps.sourceCoordinateSystem);
  const valid =
    latitude.trim() !== '' &&
    longitude.trim() !== '' &&
    Number.isFinite(Number(latitude)) &&
    Number.isFinite(Number(longitude)) &&
    Math.abs(Number(latitude)) <= 90 &&
    Math.abs(Number(longitude)) <= 180;
  return (
    <div className="space-y-3">
      {mode !== 'coordinates' ? (
        <section aria-label="附近参照物">
          <h4 className="text-sm font-medium">附近参照</h4>
          <div className="mt-2 grid max-h-40 gap-1 overflow-y-auto">
            {choices
              .filter((c) => c.type !== 'road')
              .slice(0, 10)
              .map((c, i) => (
                <Button
                  key={`${c.type}-${c.id ?? i}`}
                  variant="ghost"
                  className="h-auto justify-start whitespace-normal py-2 text-left text-[13px]"
                  title={
                    c.location
                      ? `参照物坐标 ${c.location.latitude}, ${c.location.longitude} (${c.location.coordinateSystem})，不会替换车辆定位`
                      : undefined
                  }
                  onClick={() =>
                    onReference(compactReportReference(c, road).slice(0, 200))
                  }
                >
                  <MapPin className="shrink-0" />
                  {formatLocationReference(c)}
                </Button>
              ))}
            {!choices.some((c) => c.type !== 'road') ? (
              <p className="text-[13px] text-muted-foreground">
                没有可用参照物，可根据视频路牌填写路段。
              </p>
            ) : null}
          </div>
        </section>
      ) : null}
      {mode !== 'references' ? (
        <section aria-label="定位坐标">
          {showSearch ? <LocationSearch initialQuery={road} onCoordinates={onCoordinates} /> : null}
          <div className="mt-3 grid grid-cols-2 gap-2">
            <label
              className="grid gap-1 text-[13px]"
              htmlFor="precise-latitude"
            >
              纬度
              <Input
                id="precise-latitude"
                value={latitude}
                onChange={(e) => setLatitude(e.target.value)}
                inputMode="decimal"
              />
            </label>
            <label
              className="grid gap-1 text-[13px]"
              htmlFor="precise-longitude"
            >
              经度
              <Input
                id="precise-longitude"
                value={longitude}
                onChange={(e) => setLongitude(e.target.value)}
                inputMode="decimal"
              />
            </label>
            <NativeSelect
              aria-label="坐标系"
              value={system}
              onChange={(e) =>
                setSystem(e.target.value as GpsReview['sourceCoordinateSystem'])
              }
            >
              <option>WGS-84</option>
              <option>GCJ-02</option>
            </NativeSelect>
            <Button
              size="sm"
              disabled={!valid}
              onClick={() =>
                onCoordinates({
                  latitude,
                  longitude,
                  sourceCoordinateSystem: system,
                  source: 'manual',
                  confirmed: false,
                })
              }
            >
              <Crosshair />
              应用坐标
            </Button>
            <p className="col-span-2 text-[13px] text-muted-foreground">
              填写车辆事发位置，不要填附近地标自身的位置。
            </p>
          </div>
        </section>
      ) : null}
    </div>
  );
}
