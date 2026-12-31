import {Photo} from 'src/app/core/models/photo.model';

/** How far off, in meters, the location of a photo may be before the photo is marked as not to be relied on. */
export const MAX_POSITIONING_ERROR = 50;

/** True when the camera reported that the location of the photo may be more than `MAX_POSITIONING_ERROR` off. */
export function hasInaccurateLocation(photo: Photo): boolean {
  return photo.horizontalPositioningError != null && photo.horizontalPositioningError > MAX_POSITIONING_ERROR;
}
