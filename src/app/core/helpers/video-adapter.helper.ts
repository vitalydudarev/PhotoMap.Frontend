import {Photo} from '../models/photo.model';
import {Video} from '../models/video.model';

/** The videos stand in for a photo in the grid and on the map, by an ID made of this and their own, so the two never collide. */
export const VIDEO_ID_PREFIX = 'video:';

/** The photo a video stands in for in the grid and on the map, by its preview, see `VIDEO_ID_PREFIX`. */
export function videoAdapter(video: Video): Photo {
  return {
    id: `${VIDEO_ID_PREFIX}${video.id}`,
    photoUrl: video.videoUrl,
    thumbnailSmallUrl: video.previewUrl,
    thumbnailLargeUrl: video.previewUrl,
    dateTimeTaken: video.dateTimeTaken,
    fileName: video.fileName,
    latitude: video.latitude,
    longitude: video.longitude,
    tags: video.tags,
    path: video.folderPath ? `${video.folderPath}/${video.fileName}` : undefined,
  };
}
