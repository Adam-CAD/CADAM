import type { Conversation } from '@shared/types';
import { Button } from '@/components/ui/button';
import { ClipboardCheck, CopyIcon, Loader2 } from 'lucide-react';
import { Suspense, useRef, useState } from 'react';
import {
  FacebookIcon,
  TwitterIcon,
  WhatsAppIcon,
} from '@/components/icons/CompanyIcons';
import {
  handleFacebookShare,
  handleTwitterShare,
  handleWhatsAppShare,
} from '@/utils/shareUtils';
import { MeshGifPreview } from '../viewer/MeshGifPreview';
import { OpenSCADGifPreview } from '../viewer/OpenSCADGifPreview';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { toast } from '@/hooks/use-toast';
import { setConversationPrivacy } from '@/services/conversationService';
import type React from 'react';

type ShareContentProps = {
  conversationId: string;
  linkKey?: string;
  privacy: 'public' | 'private';
  meshId?: string;
  openscadCode?: string;
};

export function ShareContent({
  conversationId,
  linkKey,
  privacy,
  meshId,
  openscadCode,
}: ShareContentProps) {
  const [justCopied, setJustCopied] = useState(false);
  const [isGenerating, setIsGenerating] = useState(false);
  const [progress, setProgress] = useState(0);
  const [readyToDownload, setReadyToDownload] = useState(false);

  const downloadGifRef = useRef<{ downloadGIF: () => Promise<void> } | null>(
    null,
  );

  const queryClient = useQueryClient();
  const linkFor = (key: string) =>
    `${window.location.origin}${import.meta.env.BASE_URL.replace(/\/$/, '')}/share/${conversationId}#${key}`;
  const isPublic = privacy === 'public';
  const shareLink = isPublic && linkKey ? linkFor(linkKey) : null;

  const copyToClipboard = async (link: string | Promise<string>) => {
    try {
      if (typeof link === 'string') {
        await navigator.clipboard.writeText(link);
      } else if (
        typeof ClipboardItem !== 'undefined' &&
        navigator.clipboard?.write
      ) {
        // WebKit requires write() during the click. Supply the confirmed link
        // asynchronously so the clipboard only changes after a successful save.
        const text = link.then(
          (url) => new Blob([url], { type: 'text/plain' }),
        );
        await Promise.all([
          text,
          navigator.clipboard.write([
            new ClipboardItem({ 'text/plain': text }),
          ]),
        ]);
      } else {
        const url = await link;
        await navigator.clipboard.writeText(url);
      }
      setJustCopied(true);
      setTimeout(() => setJustCopied(false), 2000);
    } catch {
      // The privacy mutation reports its own error if saving failed.
      if (typeof link !== 'string' && !(await link.catch(() => null))) return;
      toast({
        title: 'Couldn’t copy the link. Select the link to copy it manually.',
      });
    }
  };

  const {
    mutate: changePrivacy,
    mutateAsync: savePrivacy,
    isPending,
  } = useMutation({
    mutationFn: (newPrivacy: 'public' | 'private') =>
      setConversationPrivacy({ conversationId, newPrivacy }),
    onSuccess: async (saved) => {
      const queryKey = ['conversation', saved.id];
      await queryClient.cancelQueries({ queryKey, exact: true });
      queryClient.setQueryData<Conversation>(
        queryKey,
        (current) =>
          current && {
            ...current,
            privacy: saved.privacy,
            link_key: saved.link_key,
          },
      );
      void queryClient.invalidateQueries({ queryKey, exact: true });
      void queryClient.invalidateQueries({ queryKey: ['conversations'] });
      if (saved.privacy === 'private') setJustCopied(false);
    },
    onError: () =>
      toast({
        title: 'Couldn’t change sharing. Please try again.',
        variant: 'destructive',
      }),
  });

  return (
    <div className="flex w-full flex-col gap-6">
      <div className="flex flex-col gap-6">
        <div className="h-5 font-medium text-adam-neutral-100">
          Share public link to chat
        </div>
        <div className="flex items-center gap-3 text-xs text-adam-text-secondary">
          {isPublic ? (
            <div className="ml-1 h-1 w-1 rounded-full bg-[#64D557] outline outline-4 outline-[#79FF6B]/30" />
          ) : (
            <div className="h-3 w-3 rounded-full bg-[#FF392F] outline outline-2 outline-[#FF0000]/30" />
          )}
          {isPublic ? 'Anyone with the link can view' : 'Only you can view'}
        </div>

        {/* Local Suspense boundary — anything inside the preview (the
            OpenSCAD worker via `useOpenSCAD`, the mesh blob fetch in
            `MeshGifPreview`, react-query effects, etc.) can throw a
            promise during a normal page load. Without this fence, that
            suspension bubbles up to TanStack StartClient's `<Await>` and
            tears the whole popover subtree down — including the worker
            that's mid-compile — so the OpenSCAD STL never lands and the
            canvas stays black. Hot reload happens to skip the doomed
            path, which is why it appears to "work" after HMR. */}
        {meshId ? (
          <Suspense
            fallback={
              <div className="h-56 overflow-hidden rounded-lg border border-adam-neutral-700 bg-adam-neutral-950" />
            }
          >
            <MeshGifPreview
              ref={downloadGifRef}
              meshId={meshId}
              setIsGenerating={setIsGenerating}
              setProgress={setProgress}
              setReadyToDownload={setReadyToDownload}
            />
          </Suspense>
        ) : openscadCode ? (
          <Suspense
            fallback={
              <div className="h-56 overflow-hidden rounded-lg border border-adam-neutral-700 bg-adam-neutral-950" />
            }
          >
            <div className="h-56 overflow-hidden rounded-lg border border-adam-neutral-700 bg-adam-neutral-950">
              <OpenSCADGifPreview
                ref={downloadGifRef}
                code={openscadCode}
                setIsGenerating={setIsGenerating}
                setProgress={setProgress}
                setReadyToDownload={setReadyToDownload}
              />
            </div>
          </Suspense>
        ) : null}

        {shareLink && !isPending && (
          <div className="flex w-full flex-col gap-6">
            <div className="flex w-full items-center justify-between gap-4 rounded-full bg-adam-neutral-950 py-2 pl-6 pr-3">
              <span className="ph-no-capture ph-mask line-clamp-1 text-sm text-adam-neutral-100">
                {shareLink}
              </span>
              <button
                onClick={() => void copyToClipboard(shareLink)}
                className="flex items-center gap-2 rounded-full border-2 border-black bg-white px-4 py-2 text-sm font-medium text-black focus:outline-none"
              >
                {justCopied ? (
                  <ClipboardCheck className="h-4 w-4" />
                ) : (
                  <CopyIcon className="h-4 w-4" />
                )}
                {justCopied ? 'Copied!' : 'Copy'}
              </button>
            </div>
            <div className="grid w-full grid-cols-3 justify-between text-adam-neutral-300">
              <ShareButton
                label="WhatsApp"
                onClick={() => handleWhatsAppShare(shareLink)}
                icon={<WhatsAppIcon className="h-5 w-5" />}
              />
              <ShareButton
                label="X"
                onClick={() => handleTwitterShare(shareLink)}
                icon={<TwitterIcon className="h-5 w-5" />}
              />
              <ShareButton
                label="Facebook"
                onClick={() => handleFacebookShare(shareLink)}
                icon={<FacebookIcon className="h-5 w-5" />}
              />
            </div>
          </div>
        )}
      </div>

      {readyToDownload && (meshId || openscadCode) ? (
        <Button
          onClick={() => downloadGifRef.current?.downloadGIF()}
          disabled={isGenerating}
          className="relative overflow-hidden disabled:opacity-100"
          variant="light"
          style={
            isGenerating
              ? {
                  background: `linear-gradient(90deg, #CCCCCC ${progress * 100}%, #FFFFFF ${progress * 100}%)`,
                }
              : undefined
          }
        >
          {isGenerating ? (
            <div className="flex items-center gap-2">
              Generating...
              <Loader2 className="h-4 w-4 animate-spin" />
            </div>
          ) : (
            'Download GIF'
          )}
        </Button>
      ) : null}

      {isPublic ? (
        <Button
          variant="destructive"
          disabled={isPending}
          onClick={() => changePrivacy('private')}
        >
          Make Private
        </Button>
      ) : (
        <Button
          variant="light"
          disabled={isPending}
          onClick={() => {
            const link = savePrivacy('public').then((saved) =>
              linkFor(saved.link_key),
            );
            void copyToClipboard(link);
          }}
        >
          Share
        </Button>
      )}
    </div>
  );
}

function ShareButton({
  label,
  icon,
  onClick,
}: {
  label: string;
  icon: React.ReactNode;
  onClick: () => void;
}) {
  return (
    <div className="flex flex-col items-center gap-2">
      <button
        onClick={onClick}
        className="flex h-10 w-10 items-center justify-center rounded-full bg-adam-neutral-950 text-adam-neutral-100"
      >
        {icon}
      </button>
      <span className="text-xs">{label}</span>
    </div>
  );
}
