/* Copyright Yukino Song, SudoMaker Ltd.
 *
 * Licensed to the Apache Software Foundation (ASF) under one
 * or more contributor license agreements.  See the NOTICE file
 * distributed with this work for additional information
 * regarding copyright ownership.  The ASF licenses this file
 * to you under the Apache License, Version 2.0 (the
 * "License"); you may not use this file except in compliance
 * with the License.  You may obtain a copy of the License at
 *
 * 	http://www.apache.org/licenses/LICENSE-2.0
 *
 * Unless required by applicable law or agreed to in writing,
 * software distributed under the License is distributed on an
 * "AS IS" BASIS, WITHOUT WARRANTIES OR CONDITIONS OF ANY
 * KIND, either express or implied.  See the License for the
 * specific language governing permissions and limitations
 * under the License.
 */

import assert from 'node:assert/strict';
import test from 'node:test';
import Database from 'better-sqlite3';
import { migrateCache } from '../src/db.js';
import { createFixture } from './helpers/server.js';

const TRACK_MBID = 'aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee';
const ALBUM_MBID = '11111111-2222-4333-8444-555555555555';

function makeTrack(ratingKey, extra = {}) {
  return {
    type: 'track',
    ratingKey,
    title: `Track ${ratingKey}`,
    parentRatingKey: '10',
    parentTitle: 'Test Album',
    grandparentRatingKey: '100',
    grandparentTitle: 'Test Artist',
    duration: 180000,
    index: Number(ratingKey) || 1,
    Media: [{
      bitrate: 320,
      container: 'flac',
      audioChannels: 2,
      Part: [{
        key: `/library/parts/${ratingKey}/file.flac`,
        size: 12345678,
        file: `/music/track-${ratingKey}.flac`,
        Stream: [{
          streamType: 2,
          samplingRate: 44100,
          bitDepth: 16,
          channels: 2,
          gain: '-5.25',
          peak: '0.98',
          albumGain: '-4.1',
          albumPeak: '1',
        }],
      }],
    }],
    Guid: [{ id: `musicbrainz://recording/${TRACK_MBID}` }],
    ...extra,
  };
}

function makeAlbum(ratingKey = '10', extra = {}) {
  return {
    type: 'album',
    ratingKey,
    title: 'Test Album',
    parentRatingKey: '100',
    parentTitle: 'Test Artist',
    leafCount: 1,
    duration: 180000,
    year: 2026,
    Guid: [{ id: `mbid://${ALBUM_MBID}` }],
    ...extra,
  };
}

function makeArtist(ratingKey = '100', extra = {}) {
  return {
    type: 'artist',
    ratingKey,
    title: 'Test Artist',
    ...extra,
  };
}

test('getOpenSubsonicExtensions advertises formPost in JSON and XML and accepts POST', async (t) => {
  const { app } = await createFixture(t, (_, response) => response.writeHead(404).end());

  const jsonResp = await app.inject({
    method: 'POST',
    url: '/rest/getOpenSubsonicExtensions',
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
    payload: 'f=json',
  });
  assert.equal(jsonResp.statusCode, 200);
  const exts = jsonResp.json()['subsonic-response'].openSubsonicExtensions;
  const names = exts.map((ext) => ext.name);
  assert.ok(names.includes('formPost'));
  assert.ok(names.includes('songLyrics'));
  assert.ok(names.includes('transcodeOffset'));
  assert.deepEqual(exts.find((ext) => ext.name === 'formPost').versions, [1]);

  const xmlResp = await app.inject('/rest/getOpenSubsonicExtensions?f=xml');
  assert.equal(xmlResp.statusCode, 200);
  assert.match(xmlResp.body, /<openSubsonicExtension name="formPost" versions="1"\/>/);
});

test('song and album expose replayGain, channelCount, and musicBrainzId in JSON and XML', async (t) => {
  const { app, params } = await createFixture(t, (request, response) => {
    const url = new URL(request.url, 'http://fixture');
    if (url.pathname === '/library/metadata/1') {
      response.end(JSON.stringify({ MediaContainer: { Metadata: [makeTrack('1')] } }));
      return;
    }
    if (url.pathname === '/library/metadata/2') {
      // Zero gain is valid; missing peak/albumGain should be omitted cleanly.
      const zeroGainTrack = makeTrack('2', {
        Guid: [],
        Media: [{
          container: 'mp3',
          Part: [{
            key: '/audio/2',
            Stream: [{ streamType: 2, channels: 6, gain: 0 }],
          }],
        }],
      });
      response.end(JSON.stringify({ MediaContainer: { Metadata: [zeroGainTrack] } }));
      return;
    }
    if (url.pathname === '/library/metadata/3') {
      const bareTrack = makeTrack('3', {
        Guid: [],
        Media: [{ container: 'mp3', Part: [{ key: '/audio/3', Stream: [{ streamType: 2 }] }] }],
      });
      response.end(JSON.stringify({ MediaContainer: { Metadata: [bareTrack] } }));
      return;
    }
    if (url.pathname === '/library/metadata/10') {
      response.end(JSON.stringify({ MediaContainer: { Metadata: [makeAlbum('10')] } }));
      return;
    }
    if (url.pathname === '/library/metadata/10/children') {
      response.end(JSON.stringify({ MediaContainer: { Metadata: [makeTrack('1')], totalSize: 1 } }));
      return;
    }
    response.writeHead(404).end();
  });

  // Track 1: full replayGain, channelCount, musicBrainzId (JSON)
  const songJsonResp = await app.inject(`/rest/getSong?${new URLSearchParams({ ...params, id: '1' })}`);
  const song = songJsonResp.json()['subsonic-response'].song;
  assert.equal(song.channelCount, 2);
  assert.equal(song.musicBrainzId, TRACK_MBID);
  assert.deepEqual(song.replayGain, {
    trackGain: -5.25,
    albumGain: -4.1,
    trackPeak: 0.98,
    albumPeak: 1,
  });

  // Track 1: XML serialization uses replayGain child element and attributes for channelCount/musicBrainzId.
  const songXmlResp = await app.inject(`/rest/getSong?${new URLSearchParams({ ...params, f: 'xml', id: '1' })}`);
  assert.match(songXmlResp.body, new RegExp(`channelCount="2"`));
  assert.match(songXmlResp.body, new RegExp(`musicBrainzId="${TRACK_MBID}"`));
  assert.match(songXmlResp.body, /<replayGain trackGain="-5.25" albumGain="-4.1" trackPeak="0.98" albumPeak="1"\/>/);

  // Track 2: zero gain preserved, missing fields omitted.
  const zeroResp = await app.inject(`/rest/getSong?${new URLSearchParams({ ...params, id: '2' })}`);
  const zeroSong = zeroResp.json()['subsonic-response'].song;
  assert.equal(zeroSong.channelCount, 6);
  assert.equal(zeroSong.musicBrainzId, undefined);
  assert.deepEqual(zeroSong.replayGain, { trackGain: 0 });

  // Track 3: no replayGain object when Plex has no gain/peak data.
  const bareResp = await app.inject(`/rest/getSong?${new URLSearchParams({ ...params, f: 'xml', id: '3' })}`);
  assert.doesNotMatch(bareResp.body, /<replayGain/);

  // Album 10: musicBrainzId exposed in JSON and XML.
  const albumJsonResp = await app.inject(`/rest/getAlbum?${new URLSearchParams({ ...params, id: '10' })}`);
  const album = albumJsonResp.json()['subsonic-response'].album;
  assert.equal(album.musicBrainzId, ALBUM_MBID);
  assert.equal(album.song[0].channelCount, 2);
  assert.equal(album.song[0].replayGain.trackGain, -5.25);

  const albumXmlResp = await app.inject(`/rest/getAlbum?${new URLSearchParams({ ...params, f: 'xml', id: '10' })}`);
  assert.match(albumXmlResp.body, new RegExp(`musicBrainzId="${ALBUM_MBID}"`));
});

test('cache migration adds new columns non-destructively and cached reads preserve metadata', async (t) => {
  // Verify non-destructive ALTER TABLE upgrade from an older cache schema.
  const oldDb = new Database(':memory:');
  t.after(() => oldDb.close());
  oldDb.exec(`
    CREATE TABLE plex_library_cache_albums (
      cache_key TEXT NOT NULL,
      rating_key TEXT NOT NULL,
      order_index INTEGER NOT NULL DEFAULT 0,
      sort_key TEXT NOT NULL DEFAULT '',
      title TEXT,
      parent_rating_key TEXT,
      user_rating INTEGER,
      play_count INTEGER,
      updated_cache_at INTEGER NOT NULL,
      PRIMARY KEY (cache_key, rating_key)
    );
    CREATE TABLE plex_library_cache_tracks (
      cache_key TEXT NOT NULL,
      rating_key TEXT NOT NULL,
      order_index INTEGER NOT NULL DEFAULT 0,
      sort_key TEXT NOT NULL DEFAULT '',
      title TEXT,
      parent_rating_key TEXT,
      grandparent_rating_key TEXT,
      user_rating INTEGER,
      updated_cache_at INTEGER NOT NULL,
      PRIMARY KEY (cache_key, rating_key)
    );
    INSERT INTO plex_library_cache_albums (cache_key, rating_key, title, updated_cache_at)
      VALUES ('k', '10', 'Existing Album', 1);
    INSERT INTO plex_library_cache_tracks (cache_key, rating_key, title, updated_cache_at)
      VALUES ('k', '1', 'Existing Track', 1);
  `);
  migrateCache(oldDb);
  assert.equal(oldDb.prepare('SELECT title FROM plex_library_cache_albums WHERE rating_key = ?').get('10').title, 'Existing Album');
  assert.equal(oldDb.prepare('SELECT title FROM plex_library_cache_tracks WHERE rating_key = ?').get('1').title, 'Existing Track');
  const trackCols = new Set(oldDb.prepare('PRAGMA table_info(plex_library_cache_tracks)').all().map((c) => c.name));
  for (const col of ['audio_channels', 'audio_gain', 'audio_peak', 'audio_album_gain', 'audio_album_peak', 'musicbrainz_id']) {
    assert.ok(trackCols.has(col), `expected column ${col}`);
  }
  const albumCols = new Set(oldDb.prepare('PRAGMA table_info(plex_library_cache_albums)').all().map((c) => c.name));
  assert.ok(albumCols.has('musicbrainz_id'));

  // Verify end-to-end cache sync -> cached read round-trip.
  let trackRequests = 0;
  const { app, params } = await createFixture(t, (request, response) => {
    const url = new URL(request.url, 'http://fixture');
    if (url.pathname === '/library/sections') {
      response.end(JSON.stringify({ MediaContainer: { Directory: [{ key: '1', type: 'artist' }] } }));
      return;
    }
    if (url.pathname === '/library/sections/1/all') {
      const type = url.searchParams.get('type');
      if (type === '8') {
        response.end(JSON.stringify({ MediaContainer: { totalSize: 1, Metadata: [makeArtist('100')] } }));
        return;
      }
      if (type === '9') {
        response.end(JSON.stringify({ MediaContainer: { totalSize: 1, Metadata: [makeAlbum('10')] } }));
        return;
      }
      if (type === '10') {
        trackRequests += 1;
        response.end(JSON.stringify({ MediaContainer: { totalSize: 1, Metadata: [makeTrack('1')] } }));
        return;
      }
    }
    response.writeHead(404).end();
  });

  const first = await app.inject(`/rest/getRandomSongs?${new URLSearchParams({ ...params, size: '1' })}`);
  assert.equal(first.json()['subsonic-response'].status, 'ok');
  const cachedSong = first.json()['subsonic-response'].randomSongs.song[0];
  assert.equal(cachedSong.channelCount, 2);
  assert.equal(cachedSong.musicBrainzId, TRACK_MBID);
  assert.deepEqual(cachedSong.replayGain, {
    trackGain: -5.25,
    albumGain: -4.1,
    trackPeak: 0.98,
    albumPeak: 1,
  });

  const second = await app.inject(`/rest/getRandomSongs?${new URLSearchParams({ ...params, size: '1' })}`);
  assert.deepEqual(second.json()['subsonic-response'].randomSongs.song[0].replayGain, cachedSong.replayGain);
  assert.equal(trackRequests, 1);

  const albumList = await app.inject(`/rest/getAlbumList2?${new URLSearchParams({ ...params, type: 'newest' })}`);
  assert.equal(albumList.json()['subsonic-response'].albumList2.album[0].musicBrainzId, ALBUM_MBID);
});

test('getSimilarSongs prefers Plex Sonic nearest, then related hubs, then artist tracks', async (t) => {
  let mode = 'nearest';
  const { app, params } = await createFixture(t, (request, response) => {
    const url = new URL(request.url, 'http://fixture');
    if (url.pathname === '/library/metadata/1') {
      response.end(JSON.stringify({ MediaContainer: { Metadata: [makeTrack('1')] } }));
      return;
    }
    if (url.pathname === '/library/metadata/100') {
      response.end(JSON.stringify({ MediaContainer: { Metadata: [makeArtist('100')] } }));
      return;
    }
    if (url.pathname === '/library/metadata/1/nearest') {
      if (mode === 'nearest') {
        response.end(JSON.stringify({
          MediaContainer: {
            Metadata: [
              makeTrack('1'), // seed should be excluded
              makeArtist('999'), // non-track should be skipped
              makeTrack('22'),
              makeTrack('22'), // duplicate should be skipped
              makeTrack('11'),
            ],
          },
        }));
        return;
      }
      response.writeHead(404).end('sonic analysis unavailable');
      return;
    }
    if (url.pathname === '/library/metadata/1/related') {
      if (mode === 'related') {
        response.end(JSON.stringify({
          MediaContainer: {
            Hub: [{
              title: 'Similar Tracks',
              Metadata: [makeTrack('1'), makeTrack('33'), makeTrack('44')],
            }],
          },
        }));
        return;
      }
      response.writeHead(500).end('related unavailable');
      return;
    }
    if (url.pathname === '/library/metadata/100/nearest') {
      // Artist nearest returns artist objects, not tracks.
      response.end(JSON.stringify({ MediaContainer: { Metadata: [makeArtist('200')] } }));
      return;
    }
    if (url.pathname === '/library/metadata/100/related') {
      response.end(JSON.stringify({ MediaContainer: { Hub: [] } }));
      return;
    }
    if (url.pathname === '/library/metadata/100/allLeaves') {
      response.end(JSON.stringify({ MediaContainer: { totalSize: 2, Metadata: [makeTrack('1'), makeTrack('55')] } }));
      return;
    }
    response.writeHead(404).end();
  });

  // 1) Sonic Analysis nearest preserves order, excludes seed, skips non-tracks & duplicates.
  const sonicResp = await app.inject(`/rest/getSimilarSongs?${new URLSearchParams({ ...params, id: '1', count: '5' })}`);
  assert.deepEqual(
    sonicResp.json()['subsonic-response'].similarSongs.song.map((s) => s.id),
    ['22', '11'],
  );

  // 2) Fallback to related hubs when /nearest is unavailable.
  mode = 'related';
  const relatedResp = await app.inject(`/rest/getSimilarSongs?${new URLSearchParams({ ...params, id: '1', count: '5' })}`);
  assert.deepEqual(
    relatedResp.json()['subsonic-response'].similarSongs.song.map((s) => s.id),
    ['33', '44'],
  );

  // 3) Fallback to same-artist tracks when both /nearest and /related fail.
  mode = 'fallback';
  const fallbackResp = await app.inject(`/rest/getSimilarSongs?${new URLSearchParams({ ...params, id: '1', count: '5' })}`);
  assert.deepEqual(
    fallbackResp.json()['subsonic-response'].similarSongs.song.map((s) => s.id),
    ['55'],
  );

  // 4) getSimilarSongs2 with artist id skips artist items from /nearest and falls back cleanly.
  const artistResp = await app.inject(`/rest/getSimilarSongs2?${new URLSearchParams({ ...params, id: '100', count: '5' })}`);
  assert.deepEqual(
    artistResp.json()['subsonic-response'].similarSongs2.song.map((s) => s.id).sort(),
    ['1', '55'],
  );

  // 5) Missing item returns Subsonic error code 70.
  const missingResp = await app.inject(`/rest/getSimilarSongs?${new URLSearchParams({ ...params, id: '404' })}`);
  assert.equal(missingResp.json()['subsonic-response'].error.code, 70);
});

test('formPost works with form-urlencoded POST bodies across core REST endpoints', async (t) => {
  const { app, params } = await createFixture(t, (request, response) => {
    const url = new URL(request.url, 'http://fixture');
    if (url.pathname === '/library/metadata/10') {
      response.end(JSON.stringify({ MediaContainer: { Metadata: [makeAlbum('10')] } }));
      return;
    }
    if (url.pathname === '/library/metadata/10/children') {
      response.end(JSON.stringify({ MediaContainer: { Metadata: [makeTrack('1')], totalSize: 1 } }));
      return;
    }
    if (url.pathname === '/library/metadata/100') {
      response.end(JSON.stringify({ MediaContainer: { Metadata: [makeArtist('100')] } }));
      return;
    }
    if (url.pathname === '/library/metadata/100/children') {
      response.end(JSON.stringify({ MediaContainer: { Metadata: [makeAlbum('10')], totalSize: 1 } }));
      return;
    }
    if (url.pathname === '/playlists') {
      response.end(JSON.stringify({ MediaContainer: { Metadata: [] } }));
      return;
    }
    if (url.pathname === '/library/sections') {
      response.end(JSON.stringify({ MediaContainer: { Directory: [{ key: '1', type: 'artist' }] } }));
      return;
    }
    if (url.pathname === '/library/sections/1/all') {
      const type = url.searchParams.get('type');
      if (type === '8') {
        response.end(JSON.stringify({ MediaContainer: { totalSize: 1, Metadata: [makeArtist('100')] } }));
        return;
      }
      if (type === '9') {
        response.end(JSON.stringify({ MediaContainer: { totalSize: 1, Metadata: [makeAlbum('10')] } }));
        return;
      }
      if (type === '10') {
        response.end(JSON.stringify({ MediaContainer: { totalSize: 1, Metadata: [makeTrack('1')] } }));
        return;
      }
    }
    if (url.pathname === '/library/metadata/100/allLeaves') {
      response.end(JSON.stringify({ MediaContainer: { totalSize: 1, Metadata: [makeTrack('1')] } }));
      return;
    }
    response.writeHead(404).end();
  });

  const cases = [
    ['ping', {}],
    ['getAlbum', { id: '10' }],
    ['getArtist', { id: '100' }],
    ['getTopSongs', { artist: 'Test Artist', count: '5' }],
    ['getPlaylists', {}],
    ['getPlayQueue', {}],
  ];
  for (const [endpoint, extra] of cases) {
    const resp = await app.inject({
      method: 'POST',
      url: `/rest/${endpoint}`,
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      payload: new URLSearchParams({ ...params, ...extra }).toString(),
    });
    assert.equal(resp.statusCode, 200, `${endpoint} should return HTTP 200`);
    assert.equal(resp.json()['subsonic-response'].status, 'ok', `${endpoint} should return status ok`);
  }
});

test('getArtistInfo and getArtistInfo2 return similarArtist in JSON and XML', async (t) => {
  let sonicAvailable = true;
  const { app, params } = await createFixture(t, (request, response) => {
    const url = new URL(request.url, 'http://fixture');
    if (url.pathname === '/library/metadata/100') {
      response.end(JSON.stringify({
        MediaContainer: {
          Metadata: [makeArtist('100', { summary: 'Test Bio', Guid: [{ id: `mbid://${TRACK_MBID}` }] })],
        },
      }));
      return;
    }
    if (url.pathname === '/library/metadata/100/nearest') {
      if (sonicAvailable) {
        response.end(JSON.stringify({
          MediaContainer: {
            Metadata: [
              makeArtist('100'), // self excluded
              makeAlbum('999'), // non-artist skipped
              makeArtist('201', { title: 'Sonic Peer', childCount: 3 }),
            ],
          },
        }));
        return;
      }
      response.writeHead(404).end('no sonic');
      return;
    }
    if (url.pathname === '/library/metadata/100/related') {
      response.end(JSON.stringify({
        MediaContainer: {
          Hub: [
            { title: 'Singles & EPs', Metadata: [makeAlbum('10')] },
            {
              title: 'Similar Artists',
              Metadata: [
                makeArtist('201', { title: 'Sonic Peer', childCount: 3 }), // deduped with nearest
                makeArtist('202', { title: 'Related Peer', childCount: 5 }),
              ],
            },
          ],
        },
      }));
      return;
    }
    response.writeHead(404).end();
  });

  // Sonic + Related merged, self excluded, non-artists skipped, deduplicated.
  const info2Json = await app.inject({
    method: 'POST',
    url: '/rest/getArtistInfo2',
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
    payload: new URLSearchParams({ ...params, id: '100', count: '10' }).toString(),
  });
  const artistInfo2 = info2Json.json()['subsonic-response'].artistInfo2;
  assert.equal(artistInfo2.biography, 'Test Bio');
  assert.equal(artistInfo2.musicBrainzId, TRACK_MBID);
  assert.deepEqual(artistInfo2.similarArtist.map((a) => [a.id, a.name, a.albumCount]), [
    ['201', 'Sonic Peer', 3],
    ['202', 'Related Peer', 5],
  ]);

  // XML renders repeated <similarArtist .../> elements (not wrapped).
  const info2Xml = await app.inject(`/rest/getArtistInfo2?${new URLSearchParams({ ...params, f: 'xml', id: '100' })}`);
  assert.match(info2Xml.body, /<biography>Test Bio<\/biography>/);
  assert.match(info2Xml.body, new RegExp(`<musicBrainzId>${TRACK_MBID}</musicBrainzId>`));
  assert.match(info2Xml.body, /<similarArtist id="201" name="Sonic Peer" coverArt="201" albumCount="3"\/>/);
  assert.match(info2Xml.body, /<similarArtist id="202" name="Related Peer" coverArt="202" albumCount="5"\/>/);

  // Count limit respected and works without Sonic Analysis.
  sonicAvailable = false;
  const info1Json = await app.inject(`/rest/getArtistInfo?${new URLSearchParams({ ...params, id: '100', count: '1' })}`);
  const artistInfo = info1Json.json()['subsonic-response'].artistInfo;
  assert.equal(artistInfo.similarArtist.length, 1);
  assert.equal(artistInfo.similarArtist[0].id, '201');
  assert.equal(artistInfo.similarArtist[0].albumCount, undefined);
});

test('playlists expose composite coverArt, comment, and readonly for smart playlists', async (t) => {
  const { app, params } = await createFixture(t, (request, response) => {
    const url = new URL(request.url, 'http://fixture');
    if (url.pathname === '/playlists') {
      response.end(JSON.stringify({
        MediaContainer: {
          Metadata: [
            {
              ratingKey: '20',
              title: 'All Music',
              smart: true,
              leafCount: 10,
              duration: 600000,
              composite: '/playlists/20/composite/12345',
              summary: 'All tracks in library.',
            },
            {
              ratingKey: '21',
              title: 'My Mix',
              smart: false,
              leafCount: 2,
              duration: 120000,
              thumb: '/library/metadata/1/thumb/1',
            },
          ],
        },
      }));
      return;
    }
    if (url.pathname === '/playlists/20/composite/12345') {
      response.setHeader('content-type', 'image/jpeg');
      response.end('composite-bytes');
      return;
    }
    response.writeHead(404).end();
  });

  const resp = await app.inject(`/rest/getPlaylists?${new URLSearchParams(params)}`);
  const playlists = resp.json()['subsonic-response'].playlists.playlist;
  assert.equal(playlists[0].coverArt, '/playlists/20/composite/12345');
  assert.equal(playlists[0].comment, 'All tracks in library.');
  assert.equal(playlists[0].readonly, true);
  assert.equal(playlists[1].coverArt, '/library/metadata/1/thumb/1');
  assert.equal(playlists[1].comment, undefined);
  assert.equal(playlists[1].readonly, false);

  const coverResp = await app.inject(`/rest/getCoverArt?${new URLSearchParams({ ...params, id: playlists[0].coverArt })}`);
  assert.equal(coverResp.statusCode, 200);
  assert.equal(coverResp.body, 'composite-bytes');
});

test('getRandomSongs supports genre, fromYear, and toYear filters', async (t) => {
  const { app, params, cacheKey } = await createFixture(t, (_, response) => response.writeHead(500).end());
  const now = Math.floor(Date.now() / 1000);
  app.cacheDb.prepare(`INSERT INTO plex_library_cache_state
    (cache_key, last_synced_at, last_checked_at, updated_at) VALUES (?, ?, ?, ?)`)
    .run(cacheKey, now, Date.now(), now);
  const insertTrack = app.cacheDb.prepare(`INSERT INTO plex_library_cache_tracks
    (cache_key, rating_key, title, title_sort, year, originally_available_at, summary, updated_cache_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?)`);
  insertTrack.run(cacheKey, '1', 'Alpha', 'alpha sort', 2020, '2020-05-12', 'Track note', now);
  insertTrack.run(cacheKey, '2', 'Beta', 'beta sort', 2023, '2023-08-01', null, now);
  insertTrack.run(cacheKey, '3', 'Gamma', 'gamma sort', 2025, '2025-01-15', null, now);
  const insertGenre = app.cacheDb.prepare(`INSERT INTO plex_library_cache_track_genres
    (cache_key, track_rating_key, genre_name) VALUES (?, ?, ?)`);
  insertGenre.run(cacheKey, '1', 'Rock');
  insertGenre.run(cacheKey, '2', 'rock');
  insertGenre.run(cacheKey, '3', 'Pop');

  const byGenreYear = await app.inject(`/rest/getRandomSongs?${new URLSearchParams({
    ...params,
    genre: 'ROCK',
    fromYear: '2021',
    toYear: '2024',
  })}`);
  const songs = byGenreYear.json()['subsonic-response'].randomSongs.song;
  assert.deepEqual(songs.map((s) => s.id), ['2']);
  assert.equal(songs[0].sortName, 'beta sort');
  assert.equal(songs[0].mediaType, 'song');
  assert.deepEqual(songs[0].releaseDate, { year: 2023, month: 8, day: 1 });

  const byGenre = await app.inject(`/rest/getRandomSongs?${new URLSearchParams({ ...params, genre: 'rock' })}`);
  assert.deepEqual(byGenre.json()['subsonic-response'].randomSongs.song.map((s) => s.id).sort(), ['1', '2']);
});

test('getAlbumInfo/2 and metadata fields (sortName, mediaType, releaseDate, comment) work in JSON and XML', async (t) => {
  const { app, params, cacheKey } = await createFixture(t, (request, response) => {
    const url = new URL(request.url, 'http://fixture');
    if (url.pathname === '/library/metadata/10') {
      response.end(JSON.stringify({
        MediaContainer: {
          Metadata: [makeAlbum('10', {
            titleSort: 'Test Album Sort',
            originallyAvailableAt: '2026-03-14',
            summary: 'Album notes here.',
          })],
        },
      }));
      return;
    }
    if (url.pathname === '/library/metadata/10/children') {
      response.end(JSON.stringify({
        MediaContainer: {
          totalSize: 1,
          Metadata: [makeTrack('1', {
            titleSort: 'Track 1 Sort',
            originallyAvailableAt: '2026-03-14',
            summary: 'Track notes.',
          })],
        },
      }));
      return;
    }
    if (url.pathname === '/library/metadata/100') {
      response.end(JSON.stringify({ MediaContainer: { Metadata: [makeArtist('100')] } }));
      return;
    }
    if (url.pathname === '/library/metadata/100/nearest') {
      response.writeHead(404).end();
      return;
    }
    if (url.pathname === '/library/metadata/100/related') {
      response.end(JSON.stringify({
        MediaContainer: {
          Hub: [{ title: 'Similar Artists', Metadata: [makeArtist('201', { title: 'Cached Peer' })] }],
        },
      }));
      return;
    }
    response.writeHead(404).end();
  });

  // Seed cached artist 201 to verify albumCount enrichment in getArtistInfo2.
  app.cacheDb.prepare(`INSERT INTO plex_library_cache_artists
    (cache_key, rating_key, title, album_count, updated_cache_at) VALUES (?, '201', 'Cached Peer', 7, ?)`)
    .run(cacheKey, Math.floor(Date.now() / 1000));

  const info2Json = await app.inject({
    method: 'POST',
    url: '/rest/getAlbumInfo2',
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
    payload: new URLSearchParams({ ...params, id: '10' }).toString(),
  });
  assert.deepEqual(info2Json.json()['subsonic-response'].albumInfo2, {
    notes: 'Album notes here.',
    musicBrainzId: ALBUM_MBID,
  });

  const info1Xml = await app.inject(`/rest/getAlbumInfo?${new URLSearchParams({ ...params, f: 'xml', id: '10' })}`);
  assert.match(info1Xml.body, /<notes>Album notes here\.<\/notes>/);
  assert.match(info1Xml.body, new RegExp(`<musicBrainzId>${ALBUM_MBID}</musicBrainzId>`));

  const albumResp = await app.inject(`/rest/getAlbum?${new URLSearchParams({ ...params, id: '10' })}`);
  const album = albumResp.json()['subsonic-response'].album;
  assert.equal(album.sortName, 'Test Album Sort');
  assert.equal(album.mediaType, 'album');
  assert.equal(album.comment, 'Album notes here.');
  assert.deepEqual(album.releaseDate, { year: 2026, month: 3, day: 14 });
  assert.equal(album.song[0].sortName, 'Track 1 Sort');
  assert.equal(album.song[0].mediaType, 'song');
  assert.equal(album.song[0].comment, 'Track notes.');
  assert.deepEqual(album.song[0].releaseDate, { year: 2026, month: 3, day: 14 });

  const albumXml = await app.inject(`/rest/getAlbum?${new URLSearchParams({ ...params, f: 'xml', id: '10' })}`);
  assert.match(albumXml.body, /<releaseDate year="2026" month="3" day="14"\/>/);

  const artistInfo2 = await app.inject(`/rest/getArtistInfo2?${new URLSearchParams({ ...params, id: '100' })}`);
  assert.equal(artistInfo2.json()['subsonic-response'].artistInfo2.similarArtist[0].albumCount, 7);
});
