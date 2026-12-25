using System.Text;

namespace BehaviorCollector.Core.Util;

/// <summary>
/// 带单行最大长度上限的文本行读取器，防止对端发送无换行超大负载导致 OOM。
/// </summary>
public sealed class BoundedLineReader : IDisposable
{
    private readonly StreamReader _reader;
    private readonly int _maxChars;
    private readonly char[] _buffer = new char[4096];
    private int _pos;
    private int _len;

    public BoundedLineReader(Stream stream, Encoding encoding, int maxChars, bool leaveOpen = true)
    {
        if (maxChars <= 0)
        {
            throw new ArgumentOutOfRangeException(nameof(maxChars), "单行最大字符数必须大于 0");
        }

        _reader = new StreamReader(stream, encoding, detectEncodingFromByteOrderMarks: false, bufferSize: 4096, leaveOpen: leaveOpen);
        _maxChars = maxChars;
    }

    /// <summary>
    /// 读取下一行（不含 \r 或 \n）；流结束返回 null；单行超过上限抛出 <see cref="InvalidDataException"/>。
    /// </summary>
    public async ValueTask<string?> ReadLineAsync(CancellationToken ct = default)
    {
        var sb = new StringBuilder();
        var sawAnyChar = false;

        while (true)
        {
            if (_pos >= _len)
            {
                _len = await _reader.ReadAsync(_buffer.AsMemory(0, _buffer.Length), ct);
                _pos = 0;
                if (_len == 0)
                {
                    return sawAnyChar ? sb.ToString() : null;
                }
            }

            sawAnyChar = true;
            var start = _pos;
            while (_pos < _len)
            {
                var c = _buffer[_pos];
                if (c == '\n')
                {
                    var count = _pos - start;
                    if (sb.Length + count > _maxChars)
                    {
                        throw new InvalidDataException($"单行消息超过最大长度限制（{_maxChars} 字符）");
                    }

                    sb.Append(_buffer, start, count);
                    _pos++; // 跳过 '\n'
                    if (sb.Length > 0 && sb[^1] == '\r')
                    {
                        sb.Length--;
                    }

                    return sb.ToString();
                }

                _pos++;
            }

            var chunkLen = _pos - start;
            if (sb.Length + chunkLen > _maxChars)
            {
                throw new InvalidDataException($"单行消息超过最大长度限制（{_maxChars} 字符）");
            }

            sb.Append(_buffer, start, chunkLen);
        }
    }

    public void Dispose()
    {
        _reader.Dispose();
    }
}
