"""Turn the videos Commons refuses into WebM, the way video2commons does.

    python3 tools/video_to_webm.py [--dry] [-r] [--vp9] [--crf N] [--preset N]
                                   [--no-location] [--live-photos] <file or folder> ...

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
  --no-location leaves the place out of the file.
* The WebM is written next to the original, under the same name, and keeps the
  original's modification time, which is what the uploader dates a video by
  when the video itself says nothing.
* The short video of a Live Photo, a .mov beside a photograph of the same
  name, is left out unless --live-photos is given.

Needs ffmpeg and ffprobe with libsvtav1 (or libvpx-vp9 for --vp9) and
libopus. Nothing is uploaded and nothing is deleted.
"""
import argparse
import json
import os
import platform
import shutil
import signal
import subprocess
import sys
import tempfile
import time

# What Commons refuses and ffmpeg reads. What Commons takes (webm, ogv, mpg,
# mpeg) goes up as it is, and the rest of a camera folder, the photographs and
# the sidecars, is not video. The batch uploader names the files it leaves out
# from the same list. .ts is left out on purpose: in a folder it is as likely to
# be TypeScript as a transport stream, and .mod as likely to be music from a
# tracker as a camcorder's MPEG-2.
VIDEO_EXTENSIONS = {'3g2', '3gp', 'avi', 'dv', 'flv', 'm2ts', 'm4v', 'mkv', 'mov',
                    'mp4', 'mts', 'mxf', 'qt', 'tod', 'vob', 'wmv'}
# The photograph a Live Photo's .mov goes with.
STILL_EXTENSIONS = {'jpg', 'jpeg', 'heic', 'heif'}
# What WebM can hold as it is, so what is copied rather than encoded again.
FREE_VIDEO = {'vp8', 'vp9', 'av1'}
FREE_AUDIO = {'opus', 'vorbis'}
# The audio an iPhone 16 or later puts beside its stereo track for spatial
# audio is not one ffmpeg decodes, and it has the most channels, which is what
# ffmpeg would pick by itself. So a known codec is preferred to an unknown one.
KNOWN_AUDIO = {'aac', 'alac', 'mp3', 'mp2', 'ac3', 'eac3', 'flac', 'opus', 'vorbis',
               'amr_nb', 'amr_wb', 'wmav2', 'dts'}
# The channel layouts libopus takes. ffmpeg calls the 5.1 of an AC-3 or DTS
# track, which is what AVCHD camcorders and DVDs record, "5.1(side)", and
# libopus refuses that one, so the audio is mapped onto the nearest of these.
OPUS_LAYOUTS = 'mono|stereo|3.0|quad|5.0|5.1|6.1|7.1'
# $wgMaxUploadSize on Commons, from siteinfo on 2026-11-22.
COMMONS_MAX = 5 * 1024 ** 3
HDR = {'arib-std-b67': 'HLG', 'smpte2084': 'PQ'}
# Written into each WebM, so that a later run knows which original a WebM of
# that name came from, and doesn't take a different video for this one.
SOURCE_TAG = 'video_to_webm_source'

PROFILES = {
    # video2commons' "webm (AV1/Opus)", its default. Its lp= follows its own
    # worker count, and SVT-AV1 reads lp as a level of parallelism, not a
    # number of threads, so here the encoder is left to use the whole machine.
    'av1': {'encoder': 'libsvtav1', 'crf': 30, 'preset': 6, 'passes': 1},
    # Its "webm (VP9/Opus)": two passes, the first one faster.
    'vp9': {'encoder': 'libvpx-vp9', 'crf': 35, 'preset': 2, 'passes': 2},
}


def run_text(cmd):
    """Run a command, and read what it prints as UTF-8, whatever the locale.

    ffprobe writes its JSON in UTF-8, and a file name in it is not ASCII as soon
    as a folder is called Измайлово. Read in the code page of Windows, that
    stopped the run with a UnicodeDecodeError.
    """
    return subprocess.run(cmd, capture_output=True, text=True, encoding='utf-8',
                          errors='replace')


def probe(path):
    """What ffprobe says about a file, or None when it cannot read it."""
    run = run_text(['ffprobe', '-v', 'error', '-show_format', '-show_streams',
                    '-of', 'json', path])
    if run.returncode != 0:
        return None
    try:
        return json.loads(run.stdout)
    except ValueError:
        return None


def duration_of(info):
    try:
        return float((info or {}).get('format', {}).get('duration') or 0)
    except ValueError:
        return 0.0


def tags_of(info):
    """The tags of the container, by name in lower case."""
    return {k.lower(): v for k, v in ((info or {}).get('format', {}).get('tags') or {}).items()}


def pick_streams(info):
    """The video stream to convert and the audio stream to keep with it."""
    streams = info.get('streams', [])
    # The cover art of an .mp4 is a video stream too, and can come first. A
    # stream ffprobe cannot name is one ffmpeg cannot decode either.
    video = next((s for s in streams if s.get('codec_type') == 'video'
                  and s.get('codec_name') not in (None, '', 'none', 'unknown')
                  and not s.get('disposition', {}).get('attached_pic')), None)
    audio = [s for s in streams if s.get('codec_type') == 'audio' and
             s.get('codec_name') not in (None, '', 'none')]
    known = [s for s in audio if s['codec_name'] in KNOWN_AUDIO]
    return video, (known or audio or [None])[0]


ENCODER_OPTIONS = {}


def encoder_has(encoder, option):
    """Whether this ffmpeg's encoder takes an option.

    -dolbyvision came to libsvtav1 with FFmpeg 7.1. Debian 12 has FFmpeg 5.1 and
    Ubuntu 24.04 6.1, both with libsvtav1, and with the option passed regardless
    every conversion there failed with "Option not found".
    """
    if encoder not in ENCODER_OPTIONS:
        ENCODER_OPTIONS[encoder] = run_text(['ffmpeg', '-hide_banner', '-h', 'encoder=' + encoder]).stdout
    return ('-' + option + ' ') in ENCODER_OPTIONS[encoder]


def ffmpeg_args(src, dest, info, video, audio, profile, crf, preset, pass_no, passlog,
                keep_location):
    """The ffmpeg command for one pass of one file."""
    cmd = ['ffmpeg', '-hide_banner', '-nostdin', '-loglevel', 'error', '-y',
           '-progress', 'pipe:1', '-nostats', '-i', src,
           '-max_muxing_queue_size', '4096', '-map', '0:%d' % video['index']]
    # Only the video and the audio. A phone adds a timecode track, a track of
    # its own metadata and sometimes subtitles, and Commons keeps subtitles on
    # TimedText pages rather than in the file.
    if audio is not None and pass_no != 1:
        cmd += ['-map', '0:%d' % audio['index']]
    # The tags of the container: an iPhone's creation date and place, and the
    # name of the original.
    cmd += ['-map_metadata', '0', '-metadata', '%s=%s' % (SOURCE_TAG, os.path.basename(src))]
    if not keep_location:
        # An empty value takes a tag out: the ISO 6709 point of an iPhone, the
        # location of an Android phone, and whatever else is called so.
        cmd += [arg for key in tags_of(info) if 'location' in key
                for arg in ('-metadata', key + '=')]
    if video['codec_name'] in FREE_VIDEO:
        cmd += ['-c:v', 'copy']
    elif profile['encoder'] == 'libsvtav1':
        cmd += ['-c:v', 'libsvtav1', '-crf', str(crf), '-b:v', '0', '-preset', str(preset)]
        # An iPhone's HDR is HLG with Dolby Vision on top. SVT-AV1 carries the
        # Dolby Vision part over by default; Commons and its player make
        # nothing of it, and the HLG underneath is what every screen shows.
        if encoder_has('libsvtav1', 'dolbyvision'):
            cmd += ['-dolbyvision', '0']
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
            cmd += ['-af', 'aformat=channel_layouts=' + OPUS_LAYOUTS,
                    '-c:a', 'libopus', '-b:a', '128k', '-ar', '48000']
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
                                encoding='utf-8', errors='replace',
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


def extension(name):
    return name.rsplit('.', 1)[-1].lower() if '.' in name else ''


def is_video_name(name):
    # The '._' files are what a Mac writes beside every file on a card it
    # touched, a few kilobytes under the video's own name and extension.
    return not name.startswith('._') and extension(name) in VIDEO_EXTENSIONS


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
            elif extension(path) in ('webm', 'ogv', 'ogg', 'mpg', 'mpeg'):
                print('   %s: Commons takes it as it is' % path)
            else:
                print('   %s: not a kind of video this converts' % path)
        else:
            print('   %s: not found' % path)
    return sorted(set(os.path.abspath(p) for p in found))


def live_photo_videos(sources):
    """The .mov files that sit beside a photograph of the same name.

    An iPhone writes a Live Photo as IMG_0101.HEIC, or .JPG, and the second or
    two of IMG_0101.MOV around it. Converted with the rest of a folder, each
    became a short WebM that nobody asked for.
    """
    out = set()
    for src in sources:
        folder, name = os.path.split(src)
        if extension(name) != 'mov':
            continue
        stem = name.rsplit('.', 1)[0].lower()
        try:
            beside = os.listdir(folder)
        except OSError:
            continue
        if any(f.rsplit('.', 1)[0].lower() == stem and extension(f) in STILL_EXTENSIONS
               for f in beside):
            out.add(src)
    return out


def made_from(webm, src):
    """Whether an existing WebM is the conversion of src."""
    info = probe(webm)
    tag = tags_of(info).get(SOURCE_TAG)
    if tag is not None:
        return tag == os.path.basename(src)
    # Made before the tag existed, or by another tool: the same length is the
    # best sign left of the same video.
    made, original = duration_of(info), duration_of(probe(src))
    return bool(made and original and abs(made - original) <= 0.5)


def targets(sources):
    """Where each source goes, and whether it is already there.

    Next to the source, as <name>.webm. A name already taken, by another source
    of this run or by a file that is not this source's WebM, gives way to
    <name>-<ext>.webm, then <name>-<ext>-2.webm and so on. Not clip.mp4.webm,
    since the batch uploader tells you to rename a title with two extensions.

    Found 2026-11-22: with only the name to go by, a clip.webm converted from
    clip.mp4 alone made a later run over the folder say that clip.mov was
    already converted, and convert clip.mp4 a second time.
    """
    out, taken = {}, set()
    for src in sorted(sources):
        folder, name = os.path.split(src)
        stem, ext = os.path.splitext(name)
        n = 0
        while True:
            suffix = '' if n == 0 else ('-' + ext[1:].lower() + ('' if n == 1 else '-%d' % n))
            target = os.path.join(folder, stem + suffix + '.webm')
            n += 1
            if target.lower() in taken:
                continue
            if os.path.exists(target):
                if made_from(target, src):
                    break                     # its own WebM, from an earlier run
                continue
            break
        taken.add(target.lower())
        out[src] = target
    return out


def missing_tools(profile):
    """What this ffmpeg lacks for the profile, so it fails before the first file."""
    install = ('brew install ffmpeg' if platform.system() == 'Darwin' else
               'an ffmpeg build from ffmpeg.org that has them')
    if not shutil.which('ffmpeg') or not shutil.which('ffprobe'):
        return 'ffmpeg and ffprobe are needed; on this system, %s.' % install
    listed = run_text(['ffmpeg', '-hide_banner', '-encoders']).stdout
    lacking = [name for name in (profile['encoder'], 'libopus') if (' %s ' % name) not in listed]
    if not lacking:
        return None
    advice = 'Install %s' % install
    if lacking == ['libsvtav1'] and ' libvpx-vp9 ' in listed:
        advice = 'Try --vp9, which this ffmpeg can do, or install %s' % install
    return 'This ffmpeg has no %s. %s.' % (' or '.join(lacking), advice)


def stop_like_ctrl_c(signum, frame):
    raise KeyboardInterrupt


def main():
    # Found 2026-11-22. Killing this script alone, or closing the session it
    # ran in, ended Python without its clean-up, so ffmpeg went on encoding as
    # an orphan and a half-written .part stayed beside the original. Both
    # signals now stop it the way Ctrl-C does. Windows has no SIGHUP.
    signal.signal(signal.SIGTERM, stop_like_ctrl_c)
    if hasattr(signal, 'SIGHUP'):
        signal.signal(signal.SIGHUP, stop_like_ctrl_c)
    parser = argparse.ArgumentParser(description=__doc__.split('\n')[0])
    parser.add_argument('paths', nargs='+', metavar='file or folder')
    parser.add_argument('--dry', action='store_true', help='say what would be converted, and convert nothing')
    parser.add_argument('-r', '--recursive', action='store_true', help='look in the folders inside the folders too')
    parser.add_argument('--vp9', action='store_true', help="video2commons' VP9 profile instead of AV1")
    parser.add_argument('--crf', type=int, help='quality, lower is better and bigger (AV1 30, VP9 35)')
    parser.add_argument('--preset', type=int, help='speed, higher is faster and a little bigger (AV1 6, VP9 2)')
    parser.add_argument('--no-location', action='store_true',
                        help='leave out of the WebM the place the camera wrote')
    parser.add_argument('--live-photos', action='store_true',
                        help='convert the short videos of Live Photos too')
    args = parser.parse_args()
    profile = PROFILES['vp9' if args.vp9 else 'av1']
    crf = profile['crf'] if args.crf is None else args.crf
    preset = profile['preset'] if args.preset is None else args.preset
    problem = missing_tools(profile)
    if problem:
        print(problem)
        return 1
    sources = gather(args.paths, args.recursive)
    if not args.live_photos:
        live = live_photo_videos(sources)
        if live:
            print('%d %s of Live Photos left out (--live-photos to convert them).'
                  % (len(live), 'video' if len(live) == 1 else 'videos'))
        sources = [s for s in sources if s not in live]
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
            print('%s: already converted, left as it is' % head)
            skipped += 1
            continue
        info = probe(src)
        video, audio = pick_streams(info) if info else (None, None)
        if video is None:
            print('%s: ffprobe finds no video it can read in it, left out' % head)
            failed += 1
            continue
        print('%s  (%s)' % (head, describe(video, audio, profile)))
        if HDR.get(video.get('color_transfer')):
            hdr += 1
        if args.dry:
            continue
        duration = duration_of(info)
        # Its own name for each run, so that two runs over one folder don't
        # write into the same file.
        part = '%s.%d.part' % (dest, os.getpid())
        workdir = tempfile.mkdtemp(prefix='video_to_webm-')
        passes = 1 if video['codec_name'] in FREE_VIDEO else profile['passes']
        took = time.time()
        try:
            for pass_no in range(1, passes + 1) if passes == 2 else [0]:
                cmd = ffmpeg_args(src, part, info, video, audio, profile, crf, preset, pass_no,
                                  os.path.join(workdir, 'pass'), not args.no_location)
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
        problem = None
        if code != 0:
            problem = errors or 'ffmpeg ended with %d' % code
        else:
            # Found 2026-11-22. An original cut short, by a card pulled out too
            # early or a copy that stopped, gave a WebM of half the video with
            # an exit code of 0, and was counted as converted.
            got = duration_of(probe(part))
            if 'partial file' in errors or (duration and got < duration - max(1.0, 0.03 * duration)):
                problem = ('the WebM has %.1f s of the %.1f s the original says it has: '
                           'the original looks cut short' % (got, duration))
        if problem:
            if os.path.exists(part):
                os.remove(part)
            lines = problem.splitlines()
            # The first line is usually the cause, the last ones what followed.
            shown = lines if len(lines) <= 4 else lines[:1] + ['...'] + lines[-3:]
            print('   failed: ' + '\n   '.join(shown))
            failed += 1
            continue
        if os.path.exists(dest):
            # Written by something else while this was converting.
            os.remove(part)
            print('   failed: %s appeared meanwhile, and is left as it is' % os.path.basename(dest))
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
        print('\n%d converted, %d already converted, %d failed, in %s.'
              % (done, skipped, failed, clock(time.time() - started)))
    if hdr:
        # Measured in TimedMediaHandler on 2026-11-22: the copies Commons makes
        # for playing a video are 8-bit yuv420p, with no tone mapping.
        print('%d of them %s HDR, kept as HDR, as video2commons keeps it. Commons plays its own 8-bit copies, '
              'made without converting the colours, so they and the thumbnail can look flat.'
              % (hdr, 'is' if hdr == 1 else 'are'))
    return 1 if failed else 0


if __name__ == '__main__':
    sys.exit(main())
