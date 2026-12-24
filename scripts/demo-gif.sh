#!/bin/sh
# Turns store/demo (from tests/store/demo.test.ts) into store/demo/pelashot-demo.gif and .mp4.
set -e
cd "$(dirname "$0")/../store/demo"
inputs="-framerate 10 -i frames/%05d.jpg"
chain="[0:v]pad=1280:800:0:96[v0]"
i=0; last=v0
for row in $(node -e 'const s=require("./scenes.json");s.scenes.forEach((c,i)=>console.log(`${i}:${c.from}:${c.to}`))'); do
  idx=${row%%:*}; rest=${row#*:}; from=${rest%%:*}; to=${rest#*:}
  i=$((i+1))
  inputs="$inputs -loop 1 -framerate 10 -i band-$idx.jpg"
  chain="$chain;[$last][$i:v]overlay=0:0:shortest=1:enable='between(n\\,$from\\,$to)'[v$i]"
  last=v$i
done
ffmpeg -loglevel error -y $inputs -filter_complex "$chain" -map "[$last]" -c:v libx264 -pix_fmt yuv420p -crf 20 -movflags +faststart -map_metadata -1 pelashot-demo.mp4
ffmpeg -loglevel error -y -i pelashot-demo.mp4 -vf "fps=10,scale=800:-1:flags=lanczos,split[a][b];[a]palettegen=max_colors=128:stats_mode=diff[p];[b][p]paletteuse=dither=bayer:bayer_scale=4:diff_mode=rectangle" -map_metadata -1 pelashot-demo.gif
ls -la pelashot-demo.*
