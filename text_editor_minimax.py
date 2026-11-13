"""
text_editor_minimax
--------------------
A ComfyUI node that exposes a plain STRING input/output, paired with a
custom frontend widget (see js/text_editor_minimax.js) that renders it as a
syntax-highlighted editor for a small custom markup:

    [keyword]
    <d>...</d>
    **bold**
    00:07.200   (mm:ss.mmm timestamps)

The Python side stays intentionally simple: whatever text the widget holds
is passed straight through as output, so this node can sit at the start of
any workflow that needs hand-authored, tagged text (e.g. subtitle/cue data,
prompt templates with markers, etc).
"""

from comfy_api.latest import io


class TextEditorMinimax(io.ComfyNode):
    """Passes the edited text straight through as a STRING output."""

    @classmethod
    def define_schema(cls) -> io.Schema:
        return io.Schema(
            node_id="TextEditorMinimax",
            display_name="Text Editor (Minimax) 🍒",
            category="utils/text",
            description=(
                "Multiline text editor with highlighting for [keywords], "
                "<d>...</d> tags, **bold**, and mm:ss.mmm timestamps."
            ),
            search_aliases=["minimax", "string", "wordwrap", "multiline", "text", "editor", "subtitle", "cue", "highlight"],
            inputs=[
                io.String.Input(
                    "text",
                    multiline=True,
                    default=("Prompting guide: \n https://huggingface.co/MiniMaxAI/MiniMax-H3/tree/main/docs"),
                    tooltip="Text editor for minimax.",
                ),
            ],
            outputs=[
                io.String.Output(display_name="text"),
            ],
        )

    @classmethod
    def execute(cls, text: str = "") -> io.NodeOutput:
        return io.NodeOutput(text)


class TextEditorMinimaxV2(TextEditorMinimax):
    """Same node as v1; only the frontend editor differs.

    v2's editor types into an editable <div> instead of a <textarea>, which
    lets "Same Line Space" indent the wrapped part of long lines while keeping
    the caret lined up with the highlighted text (a textarea can't indent
    wrapped rows per line). execute() is inherited unchanged.
    """

    @classmethod
    def define_schema(cls) -> io.Schema:
        schema = super().define_schema()
        schema.node_id = "TextEditorMinimaxV2"
        schema.display_name = "Text Editor v2 (Minimax) 🍒"
        schema.search_aliases = [*schema.search_aliases, "v2", "indent"]
        return schema
