#!/usr/bin/env bash
# Generate the test clips with ffmpeg alone: 1 good take and 10 defects, a few seconds each.
# Usage: scripts/fixtures.sh [out_dir]   (default .data/fixtures)
# Deterministic (fixed noise seeds) and never committed; tests and CI regenerate them.
# The sound defects mirror tape-qc's fixtures (tape-qc/src/tape_qc/fixtures.py); the video is a
# plain set with a face-coloured box, since v1 checks no framing.
set -euo pipefail
OUT="${1:-.data/fixtures}"
mkdir -p "$OUT"
FF=(ffmpeg -hide_banner -v error -y)

# speech-like audio: 140 Hz voice with 4 harmonics, 4 Hz syllables, 1.6 s phrases with 0.4 s gaps
# speech DUR LEAD TAIL AMP -> an aevalsrc expression
speech() {
  local dur=$1 lead=$2 tail=$3 amp=$4
  local gate="between(t\\,${lead}\\,${dur}-${tail})*lt(mod(t-${lead}\\,2.0)\\,1.6)"
  local voice="(sin(2*PI*140*t)+0.5*sin(4*PI*140*t)+0.33*sin(6*PI*140*t)+0.25*sin(8*PI*140*t))"
  local syll="pow(0.5*(1+sin(2*PI*4*t))\\,1.5)"
  echo "aevalsrc=${amp}*${gate}*${voice}*${syll}:s=48000:d=${dur}"
}

# clip NAME DUR [key=value ...]   keys: amp lead tail room hum gain vcodec acodec ext vbitrate noise_video audio
clip() {
  local name=$1 dur=$2; shift 2
  local amp=0.22 lead=1 tail=1 room=0.00018 hum=0 gain=1 vcodec=libx264 acodec=pcm_s16le ext=mov vbitrate="" noisev=0 audio=1
  for kv in "$@"; do local "${kv?}"; done
  local out="$OUT/$name.$ext"
  [ -s "$out" ] && return 0
  local v="color=c=0x6b6b73:s=640x360:r=12:d=${dur},drawbox=x=250:y=80:w=140:h=190:color=0xc8aa96:t=fill"
  [ "$noisev" = 1 ] && v="$v,noise=alls=60:allf=t+u:all_seed=7"
  local args=(-f lavfi -i "$v")
  local filter="" n=0 inputs=""
  if [ "$audio" = 1 ]; then
    if [ "$amp" != 0 ]; then args+=(-f lavfi -i "$(speech "$dur" "$lead" "$tail" "$amp")"); n=$((n + 1)); inputs+="[$n:a]"; fi
    args+=(-f lavfi -i "anoisesrc=color=pink:amplitude=${room}:seed=1:r=48000:d=${dur}"); n=$((n + 1)); inputs+="[$n:a]"
    if [ "$hum" != 0 ]; then
      args+=(-f lavfi -i "sine=f=50:r=48000:d=${dur},volume=${hum}"); n=$((n + 1)); inputs+="[$n:a]"
    fi
    filter="${inputs}amix=inputs=${n}:normalize=0:duration=longest,volume=${gain}[a]"
  fi
  local enc=(-c:v "$vcodec" -pix_fmt yuv420p)
  [ "$vcodec" = libx264 ] && enc+=(-preset veryfast)
  if [ -n "$vbitrate" ]; then enc+=(-b:v "$vbitrate"); elif [ "$vcodec" = libx264 ]; then enc+=(-crf 20); else enc+=(-q:v 4); fi
  if [ "$audio" = 1 ]; then
    "${FF[@]}" "${args[@]}" -filter_complex "$filter" -map 0:v -map "[a]" "${enc[@]}" -c:a "$acodec" -t "$dur" "$out"
  else
    "${FF[@]}" "${args[@]}" "${enc[@]}" -t "$dur" "$out"
  fi
  echo "$out"
}

clip good 6
clip quiet 6 amp=0.014                     # about -44 dBFS speech: loudness red
clip clipped 6 gain=6                      # driven into full scale: clipping red
clip noisy 6 room=0.06                     # loud room tone: noise floor red
clip hummy 6 hum=0.2                       # 50 Hz mains hum between lines: noise floor red
clip silent 6 amp=0                        # no speech at all: loudness red
clip long 12                               # over a 10 s brief limit: duration red
clip deadair 10 lead=4 tail=3.5            # 7.5 s of head and tail silence: dead air amber
clip noaudio 6 audio=0 ext=mp4             # no audio track: red
clip badformat 6 vcodec=mpeg4 ext=avi      # AVI: not accepted by Casting Networks
clip oversize 6 noisev=1 vbitrate=6M       # ~4 MB: over a 2 MB test cap; Package must fit it
