import {HttpClient} from '@angular/common/http';
import {Injectable, inject} from '@angular/core';
import {Observable, catchError, map, of, shareReplay} from 'rxjs';
import {environment} from 'src/environments/environment';

interface MapboxTokenResponse {
  accessToken?: string;
}

/**
 * The Mapbox access token the backend hands out, for the Mapbox Satellite option on the map views: the same token the
 * backend geocodes the photos and videos with.
 */
@Injectable({providedIn: 'root'})
export class MapboxService {
  private readonly httpClient = inject(HttpClient);

  private accessTokenRequest?: Observable<string | undefined>;

  /**
   * The Mapbox access token, asked of the backend once and kept; undefined when the backend has none configured or could
   * not be reached.
   */
  getAccessToken(): Observable<string | undefined> {
    this.accessTokenRequest ??= this.httpClient.get<MapboxTokenResponse>(`${environment.photoMapApiUrl}/mapbox/token`).pipe(
      map(({accessToken}) => accessToken?.trim() || undefined),
      catchError(() => of(undefined)),
      shareReplay(1),
    );

    return this.accessTokenRequest;
  }
}
