set -eu
fixture=$(mktemp -d)
ffmpeg -loglevel error -f lavfi -i color=size=160x90:duration=4 -g 25 -f hls -hls_time 1 "$fixture/sample.m3u8"
echo '<title>Fixture</title><video src="sample.m3u8"></video>' > "$fixture/index.html"
python3 -m http.server 17632 --directory "$fixture" --bind 127.0.0.1 &
trap 'kill $!' EXIT
node smoke.cjs
