import { BehaviorSubject } from "rxjs";

import { dataProvider } from "./data-manager";

export const timeSubj$ = new BehaviorSubject(0);

setInterval(() => {
  timeSubj$.next(timeSubj$.getValue() + 1000);
}, 1000);

const DAY = 24 * 60 * 60 * 1000;

/**
 * The server's time with its hour replaced by the given one (the API's hour is unreliable), on the day nearest to the
 * server's own time: an hour outside 0-23 (around the server's midnight) must not move the date, which put the clock
 * a day ahead and made every train look late.
 */
function correctServerTime(serverTime: number, hour: number) {
  const corrected = new Date(serverTime);
  corrected.setHours(((hour % 24) + 24) % 24);

  // the hour may also be on the other side of midnight than the server's time
  const difference = corrected.getTime() - serverTime;
  if (difference > DAY / 2) corrected.setDate(corrected.getDate() - 1);
  else if (difference < -DAY / 2) corrected.setDate(corrected.getDate() + 1);

  return corrected.getTime();
}

const CORRECTION = new Date().getTimezoneOffset() * 60 * 1000;

dataProvider.timeData$.subscribe((timeData) => {
  if (timeData?.Time) {
    timeSubj$.next(correctServerTime(timeData.Time + CORRECTION, new Date().getUTCHours() + timeData.Timezone));
  }
});
