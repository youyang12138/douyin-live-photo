#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
build_motionphoto.py — 把「照片 + 视频」合成安卓 / 小米可播放的动态照片（Motion Photo / MicroVideo v1）
JPEG(封面) + 尾部追加 MP4 + XMP 里写 GCamera:MicroVideoOffset（从文件尾倒数的视频字节数）。

用法:
  python build_motionphoto.py cover.jpg video.mp4 out_MVIMG.jpg [--presentation 0]

依赖: 只用 Python 标准库（不需要 Pillow / exiftool）。
"""
import struct, sys, os, hashlib

SOI = b"\xff\xd8"
XMP_NS = b"http://ns.adobe.com/xap/1.0/\x00"


def read_jpeg_segments(data):
    """返回 [(marker, start, end)]，start 指向 FFxx 标记首字节。"""
    segs = []
    i, n = 2, len(data)
    while i < n - 1:
        if data[i] != 0xFF:
            break
        m = data[i + 1]
        if m == 0xDA:                       # SOS 之后是熵编码数据
            segs.append((m, i, n))
            break
        if m in (0xD8, 0xD9) or 0xD0 <= m <= 0xD7:
            segs.append((m, i, i + 2))
            i += 2
            continue
        L = (data[i + 2] << 8) | data[i + 3]
        segs.append((m, i, i + 2 + L))
        i += 2 + L
    return segs


def build_xmp(video_offset, video_length, image_length, presentation=0):
    xmp = f"""<?xpacket begin="\ufeff" id="W5M0MpCehiHzreSzNTczkc9d"?>
<x:xmpmeta xmlns:x="adobe:ns:meta/" x:xmptk="MotionPhotoBuilder">
 <rdf:RDF xmlns:rdf="http://www.w3.org/1999/02/22-rdf-syntax-ns#">
  <rdf:Description rdf:about=""
    xmlns:GCamera="http://ns.google.com/photos/1.0/camera/"
    xmlns:Container="http://ns.google.com/photos/1.0/container/"
    xmlns:Item="http://ns.google.com/photos/1.0/container/item/"
   GCamera:MicroVideo="1"
   GCamera:MicroVideoVersion="1"
   GCamera:MicroVideoOffset="{video_offset}"
   GCamera:MicroVideoPresentationTimestampUs="{presentation}">
   <Container:Directory>
    <rdf:Seq>
     <rdf:li rdf:parseType="Resource">
      <Container:Item
       Item:Mime="image/jpeg"
       Item:Semantic="Primary"
       Item:Length="{image_length}"
       Item:Padding="0"/>
     </rdf:li>
     <rdf:li rdf:parseType="Resource">
      <Container:Item
       Item:Mime="video/mp4"
       Item:Semantic="MotionPhoto"
       Item:Length="{video_length}"
       Item:Padding="0"/>
     </rdf:li>
    </rdf:Seq>
   </Container:Directory>
  </rdf:Description>
 </rdf:RDF>
</x:xmpmeta>
<?xpacket end="w"?>"""
    return xmp.encode("utf-8")


def app1_xmp(xmp_bytes):
    payload = XMP_NS + xmp_bytes
    if len(payload) + 2 > 0xFFFF:
        raise SystemExit("XMP 过大，超出 APP1 长度上限")
    return b"\xff\xe1" + struct.pack(">H", len(payload) + 2) + payload


def inject_xmp(data, xmp_seg):
    """丢掉旧 XMP，把新 XMP 紧跟 SOI 插入。"""
    out = bytearray(SOI) + bytearray(xmp_seg)
    for (m, s, e) in read_jpeg_segments(data):
        if m == 0xE1:
            L = (data[s + 2] << 8) | data[s + 3]
            if data[s + 4:s + 4 + len(XMP_NS)] == XMP_NS:
                continue
        out += data[s:e]
    return bytes(out)


def check_faststart(mp4):
    moov, mdat = mp4.find(b"moov"), mp4.find(b"mdat")
    return moov == -1 or mdat == -1 or moov < mdat


def main():
    argv = sys.argv[1:]
    if len(argv) < 3:
        print(__doc__)
        raise SystemExit(2)
    cover, video, out = argv[0], argv[1], argv[2]
    presentation = 0
    if "--presentation" in argv:
        presentation = int(argv[argv.index("--presentation") + 1])

    jpg = open(cover, "rb").read()
    if not jpg.startswith(SOI):
        raise SystemExit("封面不是 JPEG")

    mp4 = open(video, "rb").read()
    if not check_faststart(mp4):
        print("[warn] moov 在 mdat 之后，部分相册可能播不了；先 remux 成 faststart")

    vlen = len(mp4)

    # 两遍法：先按 0 占位算 image_length，再填真实值（位数可能变化）
    body = inject_xmp(jpg, app1_xmp(build_xmp(vlen, vlen, 0, presentation)))
    img_len = len(body)
    body = inject_xmp(jpg, app1_xmp(build_xmp(vlen, vlen, img_len, presentation)))
    if len(body) != img_len:
        body = inject_xmp(jpg, app1_xmp(build_xmp(vlen, vlen, len(body), presentation)))

    blob = body + mp4
    open(out, "wb").write(blob)

    print(f"cover        : {cover} ({len(jpg)} B)")
    print(f"video        : {video} ({vlen} B, faststart={check_faststart(mp4)})")
    print(f"image part   : {len(body)} B")
    print(f"MicroVideoOffset = {vlen}   (从文件尾倒数 = 视频字节数)")
    print(f"output       : {out} ({len(blob)} B)")
    print(f"sha256       : {hashlib.sha256(blob).hexdigest()}")


if __name__ == "__main__":
    main()
