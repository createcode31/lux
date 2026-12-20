import { CompositeBuffer, UmpWriter } from "googlevideo/ump";
import {
  FormatInitializationMetadata,
  MediaHeader,
  UMPPartId,
} from "googlevideo/protos";

export function player(videoId) {
  return {
    videoDetails: { videoId, title: "SABR fixture" },
    playabilityStatus: { status: "OK" },
    playerConfig: {
      mediaCommonConfig: {
        mediaUstreamerRequestConfig: { videoPlaybackUstreamerConfig: "AQID" },
      },
    },
    streamingData: {
      serverAbrStreamingUrl:
        "https://fixture.googlevideo.com/videoplayback?sabr=1&id=test",
      adaptiveFormats: [
        {
          itag: 137,
          qualityLabel: "1080p",
          height: 1080,
          mimeType: 'video/mp4; codecs="avc1.640028"',
          bitrate: 2000000,
        },
        {
          itag: 136,
          qualityLabel: "720p",
          height: 720,
          mimeType: 'video/mp4; codecs="avc1.64001f"',
          bitrate: 1500000,
        },
        {
          itag: 140,
          audioQuality: "AUDIO_QUALITY_MEDIUM",
          mimeType: 'audio/mp4; codecs="mp4a.40.2"',
          bitrate: 128000,
        },
      ],
    },
  };
}

// Exercise the wire protocol with two interleaved tracks and two responses.
export function packet(info, files, part, initialize = part === 1) {
  const buffer = new CompositeBuffer();
  const writer = new UmpWriter(buffer);
  const videoId = info.videoDetails.videoId;
  const { adaptiveFormats } = info.streamingData;
  for (const [i, file] of files.entries()) {
    const { itag, mimeType } = adaptiveFormats[i ? 2 : 1];
    const formatId = { itag, lastModified: "0" };
    if (initialize)
      writer.write(
        UMPPartId.FORMAT_INITIALIZATION_METADATA,
        FormatInitializationMetadata.encode({
          videoId,
          formatId,
          mimeType,
          endSegmentNum: "2",
          endTimeTicks: "4000",
          endTimeTimescale: "1000",
        }).finish(),
      );
    const headerId = i + 1;
    const half = Math.floor(file.length / 2);
    const chunk = part === 1 ? file.subarray(0, half) : file.subarray(half);
    writer.write(
      UMPPartId.MEDIA_HEADER,
      MediaHeader.encode({
        headerId,
        itag,
        formatId,
        videoId,
        segmentNum: part,
        segmentLengthBytes: String(chunk.length),
        startMs: String(2000 * (part - 1)),
        durationMs: "2000",
      }).finish(),
    );
    writer.write(
      UMPPartId.MEDIA,
      Buffer.concat([Buffer.from([headerId]), chunk]),
    );
    writer.write(UMPPartId.MEDIA_END, Uint8Array.of(headerId));
  }
  return Buffer.concat(buffer.chunks);
}
