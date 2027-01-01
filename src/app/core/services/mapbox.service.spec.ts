import {provideHttpClient} from '@angular/common/http';
import {HttpTestingController, provideHttpClientTesting} from '@angular/common/http/testing';
import {TestBed} from '@angular/core/testing';
import {afterEach, beforeEach, describe, expect, it} from 'vitest';

import {MapboxService} from './mapbox.service';

describe('MapboxService', () => {
  let service: MapboxService;
  let http: HttpTestingController;

  beforeEach(() => {
    TestBed.configureTestingModule({
      providers: [provideHttpClient(), provideHttpClientTesting()],
    });

    service = TestBed.inject(MapboxService);
    http = TestBed.inject(HttpTestingController);
  });

  afterEach(() => http.verify());

  it('should ask the backend for the access token once and share it', () => {
    const tokens: (string | undefined)[] = [];

    service.getAccessToken().subscribe((token) => tokens.push(token));
    service.getAccessToken().subscribe((token) => tokens.push(token));

    const request = http.expectOne((candidate) => candidate.url.endsWith('/mapbox/token'));

    expect(request.request.method).toBe('GET');
    request.flush({accessToken: 'pk.test'});

    expect(tokens).toEqual(['pk.test', 'pk.test']);
  });

  it('should give no token when the backend has none configured', () => {
    const tokens: (string | undefined)[] = [];

    service.getAccessToken().subscribe((token) => tokens.push(token));

    const request = http.expectOne((candidate) => candidate.url.endsWith('/mapbox/token'));
    request.flush('', {status: 404, statusText: 'Not Found'});

    expect(tokens).toEqual([undefined]);
  });
});
