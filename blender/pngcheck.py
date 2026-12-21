"""Validate PNG format, dimensions, checksums and complete compressed image stream."""
import struct,zlib
from pathlib import Path
def valid_png(path,width,height):
    try:
        with open(path,'rb') as f:
            if f.read(8)!=b'\x89PNG\r\n\x1a\n':return False
            started=False;ended=False;decoder=zlib.decompressobj();size=0;expected=None
            while True:
                h=f.read(8)
                if len(h)!=8:return False
                length,kind=struct.unpack('>I4s',h)
                if length>100_000_000:return False
                data=f.read(length);crc=f.read(4)
                if len(data)!=length or len(crc)!=4 or zlib.crc32(kind+data)&0xffffffff!=struct.unpack('>I',crc)[0]:return False
                if not started:
                    if kind!=b'IHDR' or length!=13:return False
                    w,h,depth,col,comp,filt,inter=struct.unpack('>IIBBBBB',data)
                    if (w,h)!=(width,height) or depth!=8 or col not in (2,6) or inter or comp or filt:return False
                    expected=h*(1+w*(3 if col==2 else 4));started=True
                if kind==b'IDAT':
                    out=decoder.decompress(data,expected-size+1);size+=len(out)
                    if size>expected or decoder.unconsumed_tail:return False
                if kind==b'IEND':
                    return length==0 and decoder.eof and size==expected and not f.read(1)
    except (OSError,ValueError,struct.error,zlib.error):return False
