"""Turn the videos Commons refuses into WebM, the way video2commons does.

    python3 tools/video_to_webm.py [--dry] [-r] [--vp9] [--crf N] [--preset N] <file or folder> ...

Commons takes video only as WebM, Ogg or MPEG, so the .mov of a phone and the
.mp4 of a camera are refused, by UploadWizard and by the batch uploader alike.
video2commons converts them on its own servers, but a user script cannot hand
it a file: it sends no CORS headers and keeps its session in a cookie of
toolforge.org, checked on 2026-11-22. So this does the same conversion here:

* AV1 with SVT-AV1 at CRF 30 and preset 6, and Opus at 128 kb/s and 48 kHz, in
  WebM. That is video2commons' default profile (backend/encode/transcode.py);
  --vp9 gives its other one, VP9 at CRF 35 in two passes.
* A stream that is already VP8, VP9 or AV1, Opus or Vorbis is copied, not
  encoded again, as video2commons does.
* The metadata of the original travels with it, so the date and the place a
  phone wrote are still in the WebM, and the batch uploader reads them there.
* The WebM is written next to the original, under the same name, and keeps the
  original's modification time, which is what the uploader dates a video by
  when the video itself says nothing.

Needs ffmpeg and ffprobe with libsvtav1 (or libvpx-vp9) and libopus, which
`brew install ffmpeg` has. Nothing is uploaded and nothing is deleted.
"""
import argparse
import json
import os
import shutil
import signal
import subprocess
import sys
import tempfile
import time

# What Commons refuses and ffmpeg reads. What Commons takes (webm, ogv, mpg,
# mpeg) goes up as it is, and the rest of a camera folder, the photographs and
# the sidecars, is not video. .ts is left out on purpose: in a folder it is as
# likely to be TypeScript as a transport stream.
VIDEO_EXTENSIONS = {'3g2', '3gp', 'avi', 'dv', 'flv', 'm2ts', 'm4v', 'mkv', 'mod',
                    'mov', 'mp4', 'mts', 'mxf', 'qt', 'tod', 'vob', 'wmv'}
# What WebM can hold as it is, so what is copied rather than encoded again.
FREE_VIDEO = {'vp8', 'vp9', 'av1'}
FREE_AUDIO = {'opus', 'vorbis'}
# The audio an iPhone 16 or later puts beside its stereo track for spatial
# audio is not one ffmpeg decodes, and it has the most channels, which is what
# ffmpeg would pick by itself. So a known codec is preferred to an unknown one.
KNOWN_AUDIO = {'aac', 'alac', 'mp3', 'mp2', 'ac3', 'eac3', 'flac', 'opus', 'vorbis',
               'amr_nb', 'amr_wb', 'wmav2', 'dts'}
# $wgMaxUploadSize on Commons, from siteinfo on 2026-11-22.
COMMONS_MAX = 5 * 1024 ** 3
HDR = {'arib-std-b67': 'HLG', 'smpte2084': 'PQ'}

PROFILES = {
    # video2commons' "webm (AV1/Opus)", its default. Its lp= follows its own
    # worker count, and SVT-AV1 reads lp as a level of parallelism, not a
    # number of threads, so here the encoder is left to use the whole machine.
    'av1': {'encoder': 'libsvtav1', 'crf': 30, 'preset': 6, 'passes': 1},
    # Its "webm (VP9/Opus)": two passes, the first one faster.
    'vp9': {'encoder': 'libvpx-vp9', 'crf': 35, 'preset': 2, 'passes': 2},
}


def probe(path):
    """What ffprobe says about a file, or None when it cannot read it."""
    run = subprocess.run(['ffprobe', '-v', 'error', '-show_format', '-show_streams',
                          '-of', 'json', path], capture_output=True, text=True)
    if run.returncode != 0:
        return None
    try:
        return json.loads(run.stdout)
    except ValueError:
        return None


def pick_streams(info):
    """The video stream to convert and the audio stream to keep with it."""
    streams = info.get('streams', [])
    # The cover art of an .mp4 is a video stream too, and can come first.
    video = next((s for s in streams if s.get('codec_type') == 'video' and
                  not s.get('disposition', {}).get('attached_pic')), None)
    audio = [s for s in streams if s.get('codec_type') == 'audio' and
             s.get('codec_name') not in (None, '', 'none')]
    known = [s for s in audio if s['codec_name'] in KNOWN_AUDIO]
    return video, (known or audio or [None])[0]


def targets(sources):
    """Where each source goes: next to it, as <name>.webm.

    A clip.mov and a clip.mp4 in one folder would both be clip.webm, so the
    second one, in the order of their names, becomes clip-mp4.webm. Not
    clip.mp4.webm, since the batch uploader tells you to rename a title with
    two extensions in it.
    """
    out, taken = {}, set()
    for src in sorted(sources):
        folder, name = os.path.split(src)
        stem, ext = os.path.splitext(name)
        target = os.path.join(folder, stem + '.webm')
        if target.lower() in taken:
            target = os.path.join(folder, '%s-%s.webm' % (stem, ext[1:].lower()))
        taken.add(target.lower())
        out[src] = target
    return out


def ffmpeg_args(src, dest, video, audio, profile, crf, preset, pass_no, passlog):
    """The ffmpeg command for one pass of one file."""
    cmd = ['ffmpeg', '-hide_banner', '-nostdin', '-loglevel', 'error', '-y',
           '-progress', 'pipe:1', '-nostats', '-i', src,
           '-max_muxing_queue_size', '4096', '-map', '0:%d' % video['index']]
    # Only the video and the audio. A phone adds a timecode track, a track of
    # its own metadata and sometimes subtitles, and Commons keeps subtitles on
    # TimedText pages rather than in the file.
    if audio is not None and pass_no != 1:
        cmd += ['-map', '0:%d' % audio['index']]
    # The tags of the container: an iPhone's creation date and place.
    cmd += ['-map_metadata', '0']
    if video['codec_name'] in FREE_VIDEO:
        cmd += ['-c:v', 'copy']
    elif profile['encoder'] == 'libsvtav1':
        # An iPhone's HDR is HLG with Dolby Vision on top. SVT-AV1 carries the
        # Dolby Vision part over by default; Commons and its player make
        # nothing of it, and the HLG underneath is what every screen shows.
        cmd += ['-c:v', 'libsvtav1', '-crf', str(crf), '-b:v', '0', '-preset', str(preset),
                '-dolbyvision', '0']
    else:
        cmd += ['-c:v', 'libvpx-vp9', '-crf', str(crf), '-b:v', '0', '-qmin', '1', '-qmax', '51',
                '-row-mt', '1', '-tile-columns', '4', '-auto-alt-ref', '1',
                '-lag-in-frames', '25', '-quality', 'good',
                '-speed', '4' if pass_no == 1 else str(preset),
                '-pass', str(pass_no), '-passlogfile', passlog]
    if pass_no == 1:
        return cmd + ['-an', '-f', 'null', os.devnull]
    if audio is not None:
        if audio['codec_name'] in FREE_AUDIO:
            cmd += ['-c:a', 'copy']
        else:
            cmd += ['-c:a', 'libopus', '-b:a', '128k', '-ar', '48000']
    return cmd + ['-f', 'webm', dest]


def run_pass(cmd, duration, label):
    """Run one ffmpeg pass, showing how far it is. Its errors, when it fails."""
    show = sys.stdout.isatty()
    started = time.time()
    with tempfile.TemporaryFile() as errors:
        # SVT-AV1 prints its own banner past ffmpeg's -loglevel; SVT_LOG=1
        # keeps it to errors. The errors go to a file rather than a pipe, so a
        # long run of warnings cannot fill a pipe nobody is reading and stall.
        proc = subprocess.Popen(cmd, stdout=subprocess.PIPE, stderr=errors, text=True,
                                env=dict(os.environ, SVT_LOG='1'))
        try:
            for line in proc.stdout:
                if show and line.startswith('out_time_us=') and duration:
                    try:
                        done = int(line.split('=', 1)[1]) / 1e6
                    except ValueError:
                        continue
                    pct = max(0, min(99, int(100 * done / duration)))
                    sys.stdout.write('\r   %s %3d%%  %s' % (label, pct, clock(time.time() - started)))
                    sys.stdout.flush()
            proc.wait()
        except KeyboardInterrupt:
            proc.terminate()
            proc.wait()
            raise
        finally:
            if show:
                sys.stdout.write('\r' + ' ' * 40 + '\r')
        errors.seek(0)
        # Bytes, since a file name in the message need not be UTF-8.
        return proc.returncode, errors.read().decode('utf-8', 'replace').strip()


def clock(seconds):
    m, s = divmod(int(seconds), 60)
    return '%d:%02d:%02d' % (m // 60, m % 60, s) if m >= 60 else '%d:%02d' % (m, s)


CODEC_NAMES = {'h264': 'H.264', 'opus': 'Opus', 'vorbis': 'Vorbis', 'mpeg4': 'MPEG-4',
               'prores': 'ProRes', 'pcm_s16le': 'PCM', 'pcm_s24le': 'PCM'}


def describe(video, audio, profile):
    """One line on what happens to each stream."""
    def name(codec):
        return CODEC_NAMES.get(codec, codec.upper())
    v = video['codec_name']
    parts = ['%s %sx%s %s' % (name(v), video.get('width'), video.get('height'),
                              'copied' if v in FREE_VIDEO else
                              '-> ' + ('AV1' if profile['encoder'] == 'libsvtav1' else 'VP9'))]
    if audio is None:
        parts.append('no audio')
    else:
        a = audio['codec_name']
        parts.append(name(a) + (' copied' if a in FREE_AUDIO else ' -> Opus'))
    hdr = HDR.get(video.get('color_transfer'))
    if hdr:
        parts.append('HDR ' + hdr)
    return ', '.join(parts)


def gather(paths, recursive):
    """Every video Commons refuses, among the files and folders given."""
    found = []
    for path in paths:
        if os.path.isdir(path):
            for root, dirs, files in os.walk(path):
                dirs[:] = sorted(d for d in dirs if not d.startswith('.')) if recursive else []
                found += [os.path.join(root, f) for f in files if is_video_name(f)]
        elif os.path.isfile(path):
            if is_video_name(os.path.basename(path)):
                found.append(path)
            else:
                print('   %s: Commons takes it as it is, or it is not a video' % path)
        else:
            print('   %s: not found' % path)
    return sorted(set(os.path.abspath(p) for p in found))


def is_video_name(name):
    # The '._' files are what a Mac writes beside every file on a card it
    # touched, a few kilobytes under the video's own name and extension.
    return not name.startswith('._') and name.rsplit('.', 1)[-1].lower() in VIDEO_EXTENSIONS and '.' in name


def missing_tools(profile):
    """What this ffmpeg lacks for the profile, so it fails before the first file."""
    if not shutil.which('ffmpeg') or not shutil.which('ffprobe'):
        return ['ffmpeg and ffprobe']
    listed = subprocess.run(['ffmpeg', '-hide_banner', '-encoders'], capture_output=True, text=True).stdout
    return [name for name in (profile['encoder'], 'libopus') if (' %s ' % name) not in listed]


def stop_like_ctrl_c(signum, frame):
    raise KeyboardInterrupt


def main():
    # Found 2026-11-22. Killing this script alone, or closing the session it
    # ran in, ended Python without its clean-up, so ffmpeg went on encoding as
    # an orphan and a half-written .part stayed beside the original. Both
    # signals now stop it the way Ctrl-C does.
    signal.signal(signal.SIGTERM, stop_like_ctrl_c)
    signal.signal(signal.SIGHUP, stop_like_ctrl_c)
    parser = argparse.ArgumentParser(description=__doc__.split('\n')[0])
    parser.add_argument('paths', nargs='+', metavar='file or folder')
    parser.add_argument('--dry', action='store_true', help='say what would be converted, and convert nothing')
    parser.add_argument('-r', '--recursive', action='store_true', help='look in the folders inside the folders too')
    parser.add_argument('--vp9', action='store_true', help="video2commons' VP9 profile instead of AV1")
    parser.add_argument('--crf', type=int, help='quality, lower is better and bigger (AV1 30, VP9 35)')
    parser.add_argument('--preset', type=int, help='speed, higher is faster and a little bigger (AV1 6, VP9 2)')
    args = parser.parse_args()
    profile = PROFILES['vp9' if args.vp9 else 'av1']
    crf = profile['crf'] if args.crf is None else args.crf
    preset = profile['preset'] if args.preset is None else args.preset
    lacking = missing_tools(profile)
    if lacking:
        print('This ffmpeg has no %s. brew install ffmpeg has them.' % ' or '.join(lacking))
        return 1
    sources = gather(args.paths, args.recursive)
    if not sources:
        print('No video here that Commons refuses.')
        return 0
    plan = targets(sources)
    done = skipped = failed = hdr = 0
    started = time.time()
    for i, src in enumerate(sources, 1):
        dest = plan[src]
        head = '[%d/%d] %s -> %s' % (i, len(sources), os.path.basename(src), os.path.basename(dest))
        if os.path.exists(dest):
            print('%s: already there, left as it is' % head)
            skipped += 1
            continue
        info = probe(src)
        video, audio = pick_streams(info) if info else (None, None)
        if video is None:
            print('%s: ffprobe finds no video in it, left out' % head)
            failed += 1
            continue
        print('%s  (%s)' % (head, describe(video, audio, profile)))
        if HDR.get(video.get('color_transfer')):
            hdr += 1
        if args.dry:
            continue
        duration = float(info.get('format', {}).get('duration') or 0)
        part = dest + '.part'
        workdir = tempfile.mkdtemp(prefix='video_to_webm-')
        passes = 1 if video['codec_name'] in FREE_VIDEO else profile['passes']
        took = time.time()
        try:
            for pass_no in range(1, passes + 1) if passes == 2 else [0]:
                cmd = ffmpeg_args(src, part, video, audio, profile, crf, preset, pass_no,
                                  os.path.join(workdir, 'pass'))
                code, errors = run_pass(cmd, duration, 'pass %d/2' % pass_no if pass_no else '')
                if code != 0:
                    break
        except KeyboardInterrupt:
            if os.path.exists(part):
                os.remove(part)
            print('\nStopped. %s was not finished, and nothing of it was kept.' % os.path.basename(src))
            return 130
        finally:
            shutil.rmtree(workdir, ignore_errors=True)
        if code != 0:
            if os.path.exists(part):
                os.remove(part)
            print('   failed: ' + ('\n   '.join(errors.splitlines()[-3:]) if errors else 'ffmpeg ended with %d' % code))
            failed += 1
            continue
        os.replace(part, dest)
        # touch -r: the uploader dates a video by this when the video gives no
        # date of its own, and a file converted today would otherwise be today.
        st = os.stat(src)
        os.utime(dest, ns=(st.st_atime_ns, st.st_mtime_ns))
        size = os.path.getsize(dest)
        print('   %.1f MB -> %.1f MB in %s' % (os.path.getsize(src) / 1e6, size / 1e6, clock(time.time() - took)))
        if size >= COMMONS_MAX:
            print('   too big for Commons, which takes up to 5 GiB: try a higher --crf, or cut it')
        done += 1
    if args.dry:
        print('\n%d to convert. Nothing was written (--dry).' % (len(sources) - skipped - failed))
    else:
        print('\n%d converted, %d already there, %d failed, in %s.' % (done, skipped, failed, clock(time.time() - started)))
    if hdr:
        # Measured in TimedMediaHandler on 2026-11-22: the copies Commons makes
        # for playing a video are 8-bit yuv420p, with no tone mapping.
        print('%d of them %s HDR, kept as HDR, as video2commons keeps it. Commons plays its own 8-bit copies, '
              'made without converting the colours, so they and the thumbnail can look flat.'
              % (hdr, 'is' if hdr == 1 else 'are'))
    return 1 if failed else 0


if __name__ == '__main__':
    sys.exit(main())
