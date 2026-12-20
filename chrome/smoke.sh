set -eu
node --test bilibili.test.js
fixture=$(mktemp -d)
ffmpeg -loglevel error -f lavfi -i color=size=160x90:duration=4 -g 25 -f hls -hls_time 1 "$fixture/sample.m3u8"
ffmpeg -loglevel error -i "$fixture/sample.m3u8" -c copy "$fixture/video.mp4"
ffmpeg -loglevel error -f lavfi -i sine=duration=4 -c:a aac "$fixture/audio.m4a"
export FIXTURE_DIR="$fixture"
echo '<title>Fixture</title><video src="sample.m3u8"></video>' > "$fixture/index.html"
python3 -m http.server 17632 --directory "$fixture" --bind 127.0.0.1 &
trap 'kill $!' EXIT
node smoke.cjs
